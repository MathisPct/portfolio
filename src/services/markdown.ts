import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import katex from 'katex';

// Rend les README comme GitHub : formules LaTeX ($…$, $$…$$, $`…`$, ```math)
// rendues avec KaTeX au build, et diagrammes ```mermaid rendus dans le navigateur.

function renderMath(tex: string, displayMode: boolean): string {
    return katex.renderToString(tex.trim(), {
        displayMode,
        throwOnError: false,
        output: 'html',
    });
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// Index du premier `$` non échappé, pour que marked s'arrête dessus.
function findDollar(src: string): number | undefined {
    const match = /(?<!\\)\$/.exec(src);
    return match ? match.index : undefined;
}

type MathToken = Tokens.Generic & { text: string; displayMode: boolean };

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
    extensions: [blockMath, inlineMath],
    renderer: {
        code({ text, lang }) {
            const language = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
            if (language === 'math') {
                return `<div class="math math-display">${renderMath(text, true)}</div>\n`;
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
