// Prints the HTML of ChatGPT's last answer, read-only, over the ChatGPT app's debug port.
// Canvases and same-origin images are inlined as data URLs so they survive outside the app.
// Sending stays with the chatgpt skill's driver, which holds the shared app lock.
const PORT = Number(process.env.CHATGPT_PORT || 9230);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.find(x => x.type === 'page' && x.url === 'app://-/index.html')
       || list.find(x => x.type === 'page' && x.url.startsWith('app://-/index.html') && !x.url.includes('overlay'));
if (!t) process.exit(2);
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const expr = `(() => {
  const MD = '[data-markdown-text-style=assistant-message]';
  const hasContent = b => (b.innerText || '').trim() || b.querySelector('img, canvas, svg');
  // The whole final answer when ChatGPT marks it; else the turn around the last non-empty text block
  // (ChatGPT can leave an empty text block after the answer).
  const finals = [...document.querySelectorAll('[data-local-conversation-final-assistant]')]
    .filter(f => [...f.querySelectorAll(MD)].some(hasContent));
  let root = finals[finals.length - 1];
  if (!root) {
    const all = [...document.querySelectorAll(MD)].filter(hasContent);
    const last = all[all.length - 1];
    if (!last) return '';
    root = last.closest('[data-response-body], article, [data-testid^=conversation-turn]') || last.parentElement;
  }
  // Top-level text blocks only (a block can contain rich cards that are themselves blocks).
  const blocks = [...root.querySelectorAll(MD)].filter(b => hasContent(b) && !b.parentElement.closest(MD));
  const KEEP = ['display', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap', 'column-gap', 'row-gap', 'grid-template-columns',
    'width', 'max-width', 'min-width', 'height', 'max-height', 'aspect-ratio', 'object-fit', 'border-radius', 'overflow', 'flex', 'flex-shrink', 'padding'];
  const parts = blocks.map(b => {
    const clone = b.cloneNode(true);
    const src = [b, ...b.querySelectorAll('*')], dst = [clone, ...clone.querySelectorAll('*')];
    // Rich cards (posters beside text, galleries) are laid out by ChatGPT's stylesheet, which the
    // copy doesn't carry: copy each card's computed layout onto it.
    src.forEach((el, i) => {
      const cs = getComputedStyle(el);
      // Cards, plus any flex or grid layout (stat grids, label/value rows) anywhere in the answer.
      const inCard = el.hasAttribute('data-d-component') || !!el.closest('[data-d-component]');
      if (!inCard && !cs.display.includes('flex') && !cs.display.includes('grid')) return;
      // Fixed sizes only for images and their frames; text boxes reflow to the new column width.
      const frame = el.tagName === 'IMG' || el.hasAttribute('data-d-image-frame') || el.hasAttribute('data-d-frame');
      const flex = cs.display.includes('flex') || cs.display.includes('grid');
      const css = KEEP.map(k => {
        const v = cs.getPropertyValue(k);
        if (!v || v === 'normal' || v === 'none' || v === 'auto' || v === '0px' || (k === 'display' && v === 'block')) return '';
        if (!frame && ['width', 'height', 'min-width', 'max-height'].includes(k)) return '';
        if (!flex && ['flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap', 'column-gap', 'row-gap'].includes(k)) return '';
        if (['object-fit', 'overflow', 'flex', 'flex-shrink'].includes(k) && (v === 'fill' || v === 'visible' || v === '0 1 auto' || v === '1')) return '';
        return k + ':' + v;
      }).filter(Boolean).join(';');
      if (css) dst[i].setAttribute('style', css);
    });
    // Chart and icon colours are often theme variables (stroke="var(--green-500)") or currentColor,
    // which mean nothing outside ChatGPT: write the colours they resolve to.
    const PAINT = { fill: 'fill', stroke: 'stroke', 'stop-color': 'stopColor', 'stop-opacity': 'stopOpacity', color: 'color' };
    src.forEach((el, i) => {
      if (!(el instanceof SVGElement)) return;
      let cs = null;
      for (const [attr, prop] of Object.entries(PAINT)) {
        const v = el.getAttribute(attr);
        if (!v || !(v.includes('var(') || v === 'currentColor')) continue;
        cs = cs || getComputedStyle(el);
        dst[i].setAttribute(attr, cs[prop]);
      }
    });
    const srcC = b.querySelectorAll('canvas'), dstC = clone.querySelectorAll('canvas');
    srcC.forEach((c, i) => { try { const img = document.createElement('img'); img.src = c.toDataURL('image/png'); dstC[i].replaceWith(img); } catch {} });
    const srcI = b.querySelectorAll('img'), dstI = clone.querySelectorAll('img');
    srcI.forEach((im, i) => {
      dstI[i].removeAttribute('srcset');
      dstI[i].setAttribute('src', im.currentSrc || im.src);
      if (!/^(blob:|app:)/.test(im.src) || !im.complete || !im.naturalWidth) return;
      try { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
            c.getContext('2d').drawImage(im, 0, 0); dstI[i].src = c.toDataURL('image/png'); } catch {}
    });
    // Drop ChatGPT's own controls (copy, retry...), but keep the text of clickable entity
    // links such as a movie or company name, which ChatGPT renders as role=button spans.
    clone.querySelectorAll('[role=button]').forEach(x => {
      if (!(x.textContent || '').trim()) return x.remove();
      // Source citations carry a site icon: small inline tags. Other clickables are entity titles.
      const cite = !!x.querySelector('img');
      const s = document.createElement(cite ? 'span' : 'strong');
      s.className = cite ? 'cg-cite' : 'cg-entity';
      s.textContent = x.textContent.trim();
      x.replaceWith(s);
    });
    clone.querySelectorAll('button').forEach(x => x.remove());
    // Placeholders ChatGPT's stylesheet keeps out of the layout would show as blank space here.
    clone.querySelectorAll('[data-d-image-loading]').forEach(x => x.remove());
    // Recharts sits in a 0x0 box sized by ChatGPT's stylesheet; let the chart's own frame size it.
    clone.querySelectorAll('[style]').forEach(x => {
      if (x.style.width === '0px' && x.style.height === '0px') { x.style.removeProperty('width'); x.style.removeProperty('height'); x.style.removeProperty('overflow'); }
    });
    clone.querySelectorAll('[aria-hidden="true"]').forEach(x => {
      if (!(x.textContent || '').trim() && !x.querySelector('img, svg, canvas, video')) x.remove();
    });
    return clone.innerHTML;
  });
  return parts.join('\\n<hr/>\\n');
})()`;
ws.onmessage = m => {
  const d = JSON.parse(m.data);
  if (d.id !== 1) return;
  process.stdout.write(d.result?.result?.value || '');
  ws.close();
  process.exit(0);
};
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }));
setTimeout(() => process.exit(3), 20000);
