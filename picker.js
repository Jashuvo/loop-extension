'use strict';

/**
 * Injected on demand. Puts a crosshair overlay on the page so the user can
 * click once to capture viewport coordinates (and a CSS selector for whatever
 * is under the cursor). Escape or right-click cancels.
 */

(() => {
  if (window.__mcrPickerActive) return;
  window.__mcrPickerActive = true;

  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;';
  const root = host.attachShadow({ mode: 'closed' });

  root.innerHTML = `
    <style>
      :host { all: initial; }
      .veil { position: fixed; inset: 0; background: rgba(15,23,42,.12); }
      .line { position: fixed; background: #ef4444; pointer-events: none; }
      .h { left: 0; right: 0; height: 1px; }
      .v { top: 0; bottom: 0; width: 1px; }
      .box {
        position: fixed; pointer-events: none;
        border: 1px solid #2563eb; background: rgba(37,99,235,.12);
        border-radius: 2px;
      }
      .tag {
        position: fixed; pointer-events: none;
        font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
        background: #0f172a; color: #f8fafc;
        padding: 4px 8px; border-radius: 6px; white-space: nowrap;
        box-shadow: 0 4px 14px rgba(0,0,0,.3); max-width: 60vw;
        overflow: hidden; text-overflow: ellipsis;
      }
      .hint {
        position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
        font: 13px/1.5 system-ui, -apple-system, sans-serif;
        background: #0f172a; color: #f8fafc;
        padding: 8px 14px; border-radius: 999px;
        box-shadow: 0 4px 14px rgba(0,0,0,.3); pointer-events: none;
      }
    </style>
    <div class="veil"></div>
    <div class="line h"></div>
    <div class="line v"></div>
    <div class="box"></div>
    <div class="tag"></div>
    <div class="hint"></div>
  `;

  root.querySelector('.hint').textContent = window.__mcrPickHint || 'Click to set the target · Esc to cancel';
  const hLine = root.querySelector('.h');
  const vLine = root.querySelector('.v');
  const box = root.querySelector('.box');
  const tag = root.querySelector('.tag');

  document.documentElement.appendChild(host);

  /** Shortest reasonably stable selector for an element. */
  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return `#${el.id}`;

    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase();

      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }

      const classes = [...node.classList]
        .filter((c) => /^[A-Za-z][\w-]*$/.test(c) && !/^(is|has)-/.test(c))
        .slice(0, 2);
      if (classes.length) part += '.' + classes.join('.');

      const parent = node.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter(
          (s) => s.tagName === node.tagName
        );
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }

      parts.unshift(part);
      node = node.parentElement;
      if (node === document.body) break;
    }
    return parts.join(' > ');
  }

  let current = { x: 0, y: 0, selector: '' };

  function onMove(e) {
    const x = e.clientX;
    const y = e.clientY;
    hLine.style.top = `${y}px`;
    vLine.style.left = `${x}px`;

    host.style.pointerEvents = 'none';
    const target = document.elementFromPoint(x, y);
    host.style.pointerEvents = '';

    if (target) {
      const r = target.getBoundingClientRect();
      // Set properties individually: `cssText +=` re-reads and re-appends the
      // whole declaration on every mousemove, which grows without bound.
      box.style.display = 'block';
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
      current.selector = cssPath(target);
    } else {
      box.style.display = 'none';
      current.selector = '';
    }

    current.x = x;
    current.y = y;
    tag.textContent = `${x}, ${y}${current.selector ? '  ·  ' + current.selector : ''}`;
    tag.style.left = `${Math.min(x + 14, window.innerWidth - 20)}px`;
    tag.style.top = `${Math.min(y + 16, window.innerHeight - 34)}px`;
  }

  function teardown() {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('contextmenu', onCancel, true);
    window.removeEventListener('keydown', onKey, true);
    host.remove();
    window.__mcrPickerActive = false;
  }

  function onClick(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    chrome.runtime.sendMessage({
      type: 'picked',
      x: current.x,
      y: current.y,
      selector: current.selector,
      forField: window.__mcrPickField || 'click',
    });
    teardown();
  }

  function onCancel(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    // Picking a coordinate attaches the debugger so the page is laid out the
    // way it will be while clicking. Backing out has to hand that back, or the
    // "being debugged" bar sits there with nothing behind it.
    chrome.runtime.sendMessage({
      type: 'pickCancelled',
      forField: window.__mcrPickField || 'click',
    });
    teardown();
  }

  function onKey(e) {
    if (e.key === 'Escape') onCancel(e);
  }

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('contextmenu', onCancel, true);
  window.addEventListener('keydown', onKey, true);
})();
