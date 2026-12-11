// A small, safe Markdown renderer for mod READMEs.
// It never parses HTML: everything is built with DOM nodes and textContent, so raw HTML in a
// README shows up as plain text. Links only open through the onLink callback (lp.openUrl in
// the app), images only load from https URLs.
(function () {
  function resolveUrl(url, base) {
    url = String(url || '').trim().replace(/^<|>$/g, '');
    if (!url || url.startsWith('#')) return null;
    if (/^https:\/\//i.test(url)) return url;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return null; // http:, javascript:, file:, data: …
    if (!base) return null;
    try {
      const u = new URL(url, base);
      return u.protocol === 'https:' ? u.href : null;
    } catch {
      return null;
    }
  }

  const INLINE = new RegExp(
    [
      String.raw`\\(?<esc>[\\\`*_{}\[\]()#+\-.!|>~<])`,
      String.raw`(?<tick>\`+)(?<code>[\s\S]*?[^\`])\k<tick>(?!\`)`,
      String.raw`!\[(?<ialt>[^\]]*)\]\(\s*<?(?<isrc>[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)`,
      String.raw`\[(?<ltext>(?:[^\[\]]|\[[^\]]*\])+)\]\(\s*<?(?<lhref>[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)`,
      String.raw`<(?<abrk>https?:\/\/[^>\s]+)>`,
      String.raw`(?<auto>https?:\/\/[^\s<>()\[\]]*[^\s<>()\[\].,;:!?'"*_])`,
      String.raw`\*\*(?=\S)(?<b1>[\s\S]+?)\*\*`,
      String.raw`(?<!\w)__(?=\S)(?<b2>[\s\S]+?)__(?!\w)`,
      String.raw`~~(?=\S)(?<del>[\s\S]+?)~~`,
      String.raw`\*(?=[^\s*])(?<i1>[\s\S]+?)\*`,
      String.raw`(?<!\w)_(?=[^\s_])(?<i2>[\s\S]+?)_(?!\w)`,
    ].join('|'),
    'g'
  );

  // Raw HTML tags are dropped (never interpreted); their text content stays.
  const stripTags = (t) => t.replace(/<br\s*\/?>/gi, ' ').replace(/<\/?[a-zA-Z][\w-]*(?:\s[^<>]*)?\/?>/g, '');

  // Strip tags before inline parsing, but leave `code spans` alone.
  const stripOutsideCode = (t) => t.split(/(`+[^`]*?`+)/).map((part, i) => (i % 2 ? part : stripTags(part))).join('');

  function inline(text, ctx, depth = 0) {
    const frag = document.createDocumentFragment();
    if (depth > 6) { frag.append(text); return frag; }
    const re = new RegExp(INLINE.source, 'g');
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(stripTags(text.slice(last, m.index)));
      last = re.lastIndex;
      const g = m.groups;
      if (g.esc != null) frag.append(g.esc);
      else if (g.code != null) {
        const c = document.createElement('code');
        c.textContent = g.code.replace(/^ (.*) $/, '$1');
        frag.append(c);
      } else if (g.isrc != null) {
        const src = resolveUrl(g.isrc, ctx.base);
        if (src) {
          const img = document.createElement('img');
          img.alt = g.ialt;
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.onerror = () => img.replaceWith(document.createTextNode(g.ialt));
          img.src = src;
          frag.append(img);
        } else if (g.ialt) frag.append(g.ialt);
      } else if (g.lhref != null) {
        frag.append(link(resolveUrl(g.lhref, ctx.base), inline(g.ltext, ctx, depth + 1), ctx));
      } else if (g.abrk != null || g.auto != null) {
        const u = g.abrk ?? g.auto;
        frag.append(link(resolveUrl(u, null), document.createTextNode(u), ctx));
      } else {
        const tag = g.b1 != null || g.b2 != null ? 'strong' : g.del != null ? 'del' : 'em';
        const e = document.createElement(tag);
        e.append(inline(g.b1 ?? g.b2 ?? g.del ?? g.i1 ?? g.i2, ctx, depth + 1));
        frag.append(e);
      }
    }
    if (last < text.length) frag.append(stripTags(text.slice(last)));
    return frag;
  }

  function link(url, content, ctx) {
    if (!url) {
      const s = document.createElement('span');
      s.append(content);
      return s;
    }
    const a = document.createElement('a');
    a.href = '#';
    a.title = url;
    a.append(content);
    a.addEventListener('click', (e) => { e.preventDefault(); ctx.onLink && ctx.onLink(url); });
    return a;
  }

  const RE = {
    fence: /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/,
    heading: /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
    hr: /^ {0,3}([-*_])(\s*\1){2,}\s*$/,
    quote: /^ {0,3}>\s?(.*)$/,
    item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
    tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
    blank: /^\s*$/,
  };

  const isBlockStart = (line) =>
    RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) || RE.item.test(line);

  const splitRow = (line) => {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  };

  function blocks(lines, ctx, depth = 0) {
    const out = document.createDocumentFragment();
    const make = (tag, text) => {
      const e = document.createElement(tag);
      if (text != null) e.append(inline(stripOutsideCode(text), ctx));
      return e;
    };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (RE.blank.test(line)) { i++; continue; }

      if ((m = line.match(RE.fence))) {
        const fence = m[1];
        const body = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) body.push(lines[i++]);
        i++;
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = body.join('\n');
        pre.append(code);
        out.append(pre);
        continue;
      }
      if ((m = line.match(RE.heading))) {
        out.append(make(`h${m[1].length}`, m[2]));
        i++;
        continue;
      }
      if (RE.hr.test(line)) { out.append(document.createElement('hr')); i++; continue; }

      if (RE.quote.test(line)) {
        const inner = [];
        while (i < lines.length && !RE.blank.test(lines[i])) {
          const q = lines[i].match(RE.quote);
          inner.push(q ? q[1] : lines[i]);
          i++;
        }
        const bq = document.createElement('blockquote');
        bq.append(depth < 8 ? blocks(inner, ctx, depth + 1) : inner.join(' '));
        out.append(bq);
        continue;
      }

      if ((m = line.match(RE.item))) {
        const baseIndent = m[1].length;
        const ordered = /\d/.test(m[2]);
        const list = document.createElement(ordered ? 'ol' : 'ul');
        if (ordered && parseInt(m[2], 10) !== 1) list.start = parseInt(m[2], 10);
        let item = null;
        const flush = () => {
          if (!item) return;
          const li = document.createElement('li');
          const content = depth < 8 ? blocks(item, ctx, depth + 1) : document.createTextNode(item.join(' '));
          // tight list item: unwrap the leading paragraph
          const first = content.firstChild;
          if (first && first.nodeName === 'P') {
            const inner = document.createDocumentFragment();
            inner.append(...first.childNodes);
            content.replaceChild(inner, first);
          }
          li.append(content);
          list.append(li);
          item = null;
        };
        while (i < lines.length) {
          const l = lines[i];
          const im = l.match(RE.item);
          if (im && im[1].length <= baseIndent + 1 && /\d/.test(im[2]) === ordered) {
            flush();
            item = [im[3]];
            i++;
            continue;
          }
          if (RE.blank.test(l)) {
            const next = lines[i + 1];
            if (next != null && (/^\s{2,}\S/.test(next) || (RE.item.test(next) && next.match(RE.item)[1].length <= baseIndent + 1))) {
              item && item.push('');
              i++;
              continue;
            }
            break;
          }
          const indented = /^\s{2,}\S/.test(l);
          if (im && !indented) break; // a different kind of list starts
          if (!indented && isBlockStart(l)) break;
          item.push(l.replace(new RegExp(`^\\s{0,${baseIndent + 4}}`), ''));
          i++;
        }
        flush();
        out.append(list);
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) {
        const table = document.createElement('table');
        const head = document.createElement('tr');
        for (const c of splitRow(line)) head.append(make('th', c));
        const thead = document.createElement('thead');
        thead.append(head);
        const tbody = document.createElement('tbody');
        i += 2;
        while (i < lines.length && lines[i].includes('|') && !RE.blank.test(lines[i])) {
          const tr = document.createElement('tr');
          for (const c of splitRow(lines[i])) tr.append(make('td', c));
          tbody.append(tr);
          i++;
        }
        table.append(thead, tbody);
        const wrap = document.createElement('div');
        wrap.className = 'md-table';
        wrap.append(table);
        out.append(wrap);
        continue;
      }

      // paragraph (with setext headings)
      const para = [line.trim()];
      i++;
      let heading = 0;
      while (i < lines.length && !RE.blank.test(lines[i])) {
        if (/^ {0,3}=+\s*$/.test(lines[i])) { heading = 1; i++; break; }
        if (/^ {0,3}-+\s*$/.test(lines[i])) { heading = 2; i++; break; }
        if (isBlockStart(lines[i])) break;
        para.push(lines[i].trim());
        i++;
      }
      const p = make(heading ? `h${heading}` : 'p', para.join(' '));
      if (p.textContent.trim() || p.querySelector('img')) out.append(p);
    }
    return out;
  }

  // renderMarkdown(text, { base, onLink }) -> DocumentFragment
  // base: URL that relative links/images resolve against; onLink(url): called for link clicks.
  window.renderMarkdown = function renderMarkdown(text, ctx = {}) {
    const clean = String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\t/g, '    ');
    return blocks(clean.split('\n'), ctx);
  };
})();
