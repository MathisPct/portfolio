import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import katex from 'katex';
import { deflateRawSync } from 'node:zlib';

// Rend les README comme GitHub : formules LaTeX ($…$, $$…$$, $`…`$, ```math)
// rendues avec KaTeX au build, et diagrammes ```mermaid rendus dans le navigateur.
// Les diagrammes PlantUML (```plantuml ou @startuml … @enduml) sont affichés en
// image SVG générée par le serveur PlantUML.

const PLANTUML_SERVER = 'https://www.plantuml.com/plantuml/svg/';
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PLANTUML_BASE64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

// Lettres accentuées (è, é, ç… ou \`e, \'e, \c{c}…) : KaTeX les découpe en lettre + accent
// dessinés à part, entre lesquels le navigateur peut couper la ligne (« paramè / tres »).
// Écrites \char"E8{}, elles restent un seul caractère.
const TEXT_ACCENTS: Record<string, string> = { '`': '\u0300', "'": '\u0301', '^': '\u0302', '"': '\u0308', '~': '\u0303', c: '\u0327' };

function keepAccentedLetters(tex: string): string {
    return tex
        .replace(/(?<!\\)\\([`'^"~]|c(?=\{))(?:\{([A-Za-z])\}|([A-Za-z]))/g, (match, accent, braced, bare) =>
            ((braced ?? bare) + TEXT_ACCENTS[accent]).normalize('NFC'),
        )
        .replace(/[\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u017F]/g, (letter) =>
            `\\char"${letter.codePointAt(0)!.toString(16).toUpperCase()}{}`,
        );
}

function renderMath(tex: string, displayMode: boolean): string {
    const html = katex.renderToString(keepAccentedLetters(tex.trim()), {
        displayMode,
        throwOnError: false,
        output: 'html',
        // Les polices KaTeX n'ont pas les lettres accentuées : le navigateur les prend
        // dans la police de secours, inutile de le signaler à chaque formule.
        strict: (code: string) => (code === 'symbolNotInFont' ? 'ignore' : 'warn'),
    });
    // KaTeX écrit les espaces d'un \text{…} en espaces insécables : rendus sécables, le
    // texte peut passer à la ligne entre ses mots. (~ et \ gardent leurs espaces insécables.)
    return html.replace(/<span class="mord">([^<]*)<\/span>/g, (match, text) =>
        `<span class="mord">${text.replace(/\u00a0/g, ' ')}</span>`,
    );
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// Encodage des URL PlantUML : deflate brut puis base64 avec l'alphabet PlantUML.
// https://plantuml.com/text-encoding
export function encodePlantUml(source: string): string {
    const deflated = deflateRawSync(Buffer.from(source, 'utf8'), { level: 9 });
    const padded = Buffer.concat([deflated, Buffer.alloc((3 - (deflated.length % 3)) % 3)]);
    return [...padded.toString('base64')]
        .map((char) => PLANTUML_BASE64[BASE64.indexOf(char)])
        .join('');
}

function renderPlantUml(source: string): string {
    let diagram = source.trim();
    if (!/^@start\w+/.test(diagram)) {
        diagram = `@startuml\n${diagram}\n@enduml`;
    }
    const src = PLANTUML_SERVER + encodePlantUml(diagram);
    return `<p class="plantuml"><img src="${src}" alt="Diagramme PlantUML" loading="lazy" /></p>\n`;
}

// Index du premier `$` non échappé, pour que marked s'arrête dessus.
function findDollar(src: string): number | undefined {
    const match = /(?<!\\)\$/.exec(src);
    return match ? match.index : undefined;
}

type MathToken = Tokens.Generic & { text: string; displayMode: boolean };

// Diagramme PlantUML écrit directement dans le README, sans bloc de code.
const plantUmlBlock: TokenizerAndRendererExtension = {
    name: 'plantUml',
    level: 'block',
    start(src) {
        const match = /^ {0,3}@startuml/m.exec(src);
        return match ? match.index : undefined;
    },
    tokenizer(src) {
        const match = /^ {0,3}(@startuml[\s\S]*?@enduml)[^\n]*(?:\n+|$)/.exec(src);
        if (match) {
            return { type: 'plantUml', raw: match[0], text: match[1] };
        }
    },
    renderer(token) {
        return renderPlantUml((token as Tokens.Generic).text);
    },
};

const blockMath: TokenizerAndRendererExtension = {
    name: 'blockMath',
    level: 'block',
    // Un bloc $$ ne commence qu'en début de ligne.
    start(src) {
        const match = /^ {0,3}\$\$/m.exec(src);
        return match ? match.index : undefined;
    },
    tokenizer(src) {
        const match = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
        if (match) {
            return { type: 'blockMath', raw: match[0], text: match[1], displayMode: true };
        }
    },
    renderer(token) {
        return `<div class="math math-display">${renderMath((token as MathToken).text, true)}</div>\n`;
    },
};

const inlineMath: TokenizerAndRendererExtension = {
    name: 'inlineMath',
    level: 'inline',
    start: findDollar,
    tokenizer(src) {
        // $$…$$ au milieu d'une ligne : formule en mode display
        let match = /^\$\$((?:\\.|[^\\$])+?)\$\$/.exec(src);
        if (match) {
            return { type: 'inlineMath', raw: match[0], text: match[1], displayMode: true };
        }
        // Syntaxe GitHub $`…`$
        match = /^\$`([^`]+)`\$/.exec(src);
        if (match) {
            return { type: 'inlineMath', raw: match[0], text: match[1], displayMode: false };
        }
        // $…$ : pas d'espace juste après l'ouverture ni juste avant la fermeture,
        // et pas de chiffre après la fermeture (évite « 5$ et 10$ »).
        match = /^\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
        if (match) {
            return { type: 'inlineMath', raw: match[0], text: match[1], displayMode: false };
        }
    },
    renderer(token) {
        const { text, displayMode } = token as MathToken;
        return `<span class="math math-${displayMode ? 'display' : 'inline'}">${renderMath(text, displayMode)}</span>`;
    },
};

const markdown = new Marked({ gfm: true });

markdown.use({
    extensions: [plantUmlBlock, blockMath, inlineMath],
    renderer: {
        code({ text, lang }) {
            const language = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
            if (language === 'math') {
                return `<div class="math math-display">${renderMath(text, true)}</div>\n`;
            }
            if (language === 'plantuml' || language === 'puml' || language === 'uml') {
                return renderPlantUml(text);
            }
            if (language === 'mermaid') {
                return `<pre class="mermaid">${escapeHtml(text)}</pre>\n`;
            }
            return false;
        },
    },
});

export function renderMarkdown(source: string): string {
    return markdown.parse(source, { async: false }) as string;
}
