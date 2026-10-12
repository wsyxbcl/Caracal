// Small string helpers: HTML escaping, inline markdown, CSV cells.



export function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

// Render a small, developer-authored subset of Markdown (links and inline
// code) for help copy. The input is HTML-escaped first, so only these two
// constructs become markup.
export function renderInlineMarkdown(value) {
    return escapeHtml(value)
        .replace(
            /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
            '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
        )
        .replace(/`([^`]+)`/g, "<code>$1</code>");
} // level -> { btn, panel }

export const escHtml = (s) =>
    String(s).replace(
        /[&<>]/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c],
    );
export const escAttr = (s) => String(s).replace(/"/g, "&quot;");
export const csvCell = (s) => {
    s = String(s);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
