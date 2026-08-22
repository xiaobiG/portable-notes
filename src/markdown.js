function protectMathOutsideCode(source) {
  const formulas = [];
  const placeholder = (display, expression) => {
    const index = formulas.push({ display, expression }) - 1;
    return `<span data-pn-math="${index}"></span>`;
  };

  const processText = (text) => text
    .replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_, expression) => placeholder(true, expression.trim()))
    .replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_, expression) => placeholder(false, expression.trim()));

  const neutralSource = String(source ?? '').replace(/javascript\s*:/gi, 'blocked:');
  const fencedParts = neutralSource.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  const protectedSource = fencedParts.map((part, fenceIndex) => {
    if (fenceIndex % 2 === 1) return part;
    return part
      .split(/(`+[^`\n]*?`+)/g)
      .map((inlinePart, inlineIndex) => inlineIndex % 2 === 1 ? inlinePart : processText(inlinePart))
      .join('');
  }).join('');

  return { protectedSource, formulas };
}

export function renderMarkdown(source, dependencies = {}) {
  const markedApi = dependencies.marked ?? globalThis.marked;
  const purifier = dependencies.purifier ?? globalThis.DOMPurify;
  const katexApi = dependencies.katex ?? globalThis.katex;

  if (!markedApi?.parse || !purifier?.sanitize || !katexApi?.renderToString) {
    throw new Error('Markdown renderer dependencies are unavailable');
  }

  const { protectedSource, formulas } = protectMathOutsideCode(source);
  const parsed = markedApi.parse(protectedSource, {
    gfm: true,
    breaks: false
  });

  let safeHtml = purifier.sanitize(parsed, {
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: true
  });

  safeHtml = safeHtml.replace(/<span data-pn-math="(\d+)"><\/span>/g, (token, rawIndex) => {
    const formula = formulas[Number(rawIndex)];
    if (!formula) return token;
    try {
      return katexApi.renderToString(formula.expression, {
        displayMode: formula.display,
        throwOnError: false,
        strict: 'warn',
        output: 'htmlAndMathml'
      });
    } catch {
      return `<code class="math-error">${escapeHtml(formula.expression)}</code>`;
    }
  });

  return purifier.sanitize(safeHtml, {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    ALLOW_DATA_ATTR: false
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}
