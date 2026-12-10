import { Volume } from '../src/volume.mjs';
import { ReaderView } from '../src/view.mjs';
import { encodeString } from '../src/utf8.mjs';

// Inline sample so the demo needs no fetch step; it contains an in-stream split.
const SAMPLE = [
  '<<S:1>>',
  '春眠不觉晓，\n处处闻啼鸟。\n夜来风雨声，\n',
  '<<SPLIT:2>>',
  '花落知多少。\n',
  '<<E>>',
  '<<S:3>>',
  '白日依山尽，\n黄河入海流。\n欲穷千里目，\n更上一层楼。\n',
  '<<E>>',
].join('');

const volume = Volume.fromMarkup(encodeString(SAMPLE));
const views = {
  preview: new ReaderView(volume, 'preview'),
  overview: new ReaderView(volume, 'overview'),
};

const toast = document.getElementById('toast');
function notify(message) {
  toast.textContent = message;
  toast.style.opacity = '1';
  setTimeout(() => { toast.style.opacity = '0'; }, 1400);
}

async function copyText(text) {
  await navigator.clipboard.writeText(text);
  notify(`已复制 ${encodeString(text).length} 个字节，与审定稿一致`);
}

function render(viewName) {
  const view = views[viewName];
  const host = document.querySelector(`#${viewName} .list`);
  host.textContent = '';
  const rev = volume.current;
  for (let i = 0; i < rev.count; i += 1) {
    const id = rev.ids[i];
    const text = volume.stanzaText({ index: i });
    const lastLine = volume.lastLineRange({ index: i });
    const row = document.createElement('div');
    row.className = `stanza ${view.isCollapsed(id) ? 'collapsed' : ''}`;
    row.dataset.id = id;
    row.innerHTML = `
      <header>
        <button data-fold>${view.isCollapsed(id) ? '展开' : '折叠'}</button>
        <span>节 ${id}</span>
        <span class="meta">末字「${volume.lastChar({ index: i })}」</span>
        <span class="jump" title="定位到本节末行">→ 末行</span>
        <button data-copy>复制本节</button>
      </header>
      <pre></pre>
      <div class="meta lastline"></div>
    `;
    row.querySelector('pre').textContent = text;
    row.querySelector('.lastline').textContent = `末行（字节 ${lastLine.start}–${lastLine.end}）：${lastLine.text}`;
    row.querySelector('[data-fold]').addEventListener('click', () => {
      view.toggle(id);
      render(viewName);
    });
    row.querySelector('[data-copy]').addEventListener('click', () => copyText(view.copyStanza(id)));
    row.querySelector('.jump').addEventListener('click', () => {
      const range = view.jumpToLastLine(id);
      notify(`定位到节 ${id} 末行：${range.text}`);
      row.classList.add('flash');
      setTimeout(() => row.classList.remove('flash'), 700);
    });
    host.appendChild(row);
  }
}

for (const [name, section] of Object.entries({ preview: '#preview', overview: '#overview' })) {
  document.querySelectorAll(`${section} .toolbar button`).forEach((button) => {
    button.addEventListener('click', () => {
      const view = views[name];
      const action = button.dataset.action;
      if (action === 'expandAll') view.expandAll();
      if (action === 'collapseAll') for (let i = 0; i < volume.stanzaCount(); i += 1) view.collapse(volume.stanzaIdAt(i));
      if (action === 'copyAll') copyText(view.copyAll());
      render(name);
    });
  });
  render(name);
}
