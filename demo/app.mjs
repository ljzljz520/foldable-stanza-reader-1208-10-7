import { Volume } from '../src/volume.mjs';
import { ReaderView } from '../src/view.mjs';
import { RoleVolume } from '../src/roles.mjs';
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

// A short role-marked rehearsal for the casting panel: solo, chorus and a
// stage direction in scene 1, then a mid-rehearsal reassignment in scene 2.
const REHEARSAL = [
  '<<S:1>>\n',
  '<<CAST:1:沈砚>><<CAST:2:柳三>><<CAST:3:白露>><<CAST:4:程七>>\n',
  '<<D>>开场：灯亮，四人立于台前\n',
  '<<R:1>>沈砚引一句\n',
  '<<R:2>>柳三接一句\n',
  '<<R:3>>白露转一句\n',
  '<<R:4>>程七收一句\n',
  '<<R:1>>沈砚再引\n',
  '<<R:2>>柳三再接\n',
  '<<R:3>>白露再转\n',
  '<<R:4>>程七再收\n',
  '<<D>>合念起\n',
  '<<C:1:2>>\n',
  '沈砚合念上句\n',
  '柳三合念下句\n',
  '二人同收此尾\n',
  '<<CE>>\n',
  '<<D>>合念止，灯暗\n',
  '<<E>>\n',
  '<<S:2>>\n',
  '<<CAST:1:沈砚>><<CAST:2:程七>><<CAST:3:白露>><<CAST:4:程七>>\n',
  '<<D>>换人：程七代柳三领合念\n',
  '<<R:1>>沈砚开场\n',
  '<<R:2>>程七续领此角\n',
  '<<R:1>>沈砚收场\n',
  '<<E>>\n',
].join('');

const volume = Volume.fromMarkup(encodeString(SAMPLE));
const rehearsal = RoleVolume.fromStream(encodeString(REHEARSAL));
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

// --- Role casting panel ------------------------------------------------------
function renderDirections() {
  const host = document.querySelector('#rehearsal .directions');
  host.textContent = '';
  for (const block of rehearsal.directions()) {
    const group = document.createElement('div');
    group.className = 'dir-block';
    const title = document.createElement('div');
    title.className = 'meta';
    title.textContent = `第 ${block.sceneId} 幕 · 舞台提示`;
    group.appendChild(title);
    for (const line of block.lines) {
      const item = document.createElement('div');
      item.className = 'dir-line';
      item.textContent = line.text;
      group.appendChild(item);
    }
    host.appendChild(group);
  }
}

function renderCast() {
  const roster = document.querySelector('#rehearsal .roster');
  roster.textContent = '';
  for (let s = 0; s < rehearsal.sceneCount; s += 1) {
    const cast = rehearsal.sceneCast(s);
    const item = document.createElement('div');
    item.className = 'meta';
    const names = [...cast.entries()].map(([role, actor]) => `角色${role}=${actor}`).join('，');
    item.textContent = `第 ${rehearsal.sceneIdAt(s)} 幕：${names}`;
    roster.appendChild(item);
  }
}

function renderBook(actor) {
  const preview = document.querySelector('#rehearsal .book');
  const items = actor === '__none__' ? [] : rehearsal.claimFull(actor).items;
  preview.textContent = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'meta';
    empty.textContent =
      actor === '__none__' ? '选择一位演员领取完整词本' : '这位演员在本场没有可领的词';
    preview.appendChild(empty);
    return;
  }
  const last = items[items.length - 1];
  const header = document.createElement('div');
  header.className = 'meta';
  header.textContent = `${actor} 领取 ${items.length} 句，最后一幕为第 ${last.sceneId} 幕`;
  preview.appendChild(header);
  for (const item of items) {
    const row = document.createElement('div');
    row.className = `book-line kind-${item.kind}`;
    row.innerHTML = `<span class="meta">幕 ${item.sceneId} · ${item.kind}${item.shared ? ' · 合念尾' : ''}</span> `;
    row.appendChild(document.createTextNode(item.text));
    preview.appendChild(row);
  }
}

function fillActors() {
  const select = document.querySelector('#rehearsal .actor-pick');
  select.textContent = '';
  const placeholder = document.createElement('option');
  placeholder.value = '__none__';
  placeholder.textContent = '选择演员';
  select.appendChild(placeholder);
  const actors = new Set();
  for (let s = 0; s < rehearsal.sceneCount; s += 1) {
    for (const actor of rehearsal.sceneCast(s).values()) actors.add(actor);
  }
  for (const actor of actors) {
    const option = document.createElement('option');
    option.value = actor;
    option.textContent = actor;
    select.appendChild(option);
  }
  select.addEventListener('change', () => renderBook(select.value));
}

renderDirections();
renderCast();
fillActors();
renderBook('__none__');

// A range claim demo: click two book lines to select a paragraph, then claim.
let rangeStart = null;
document.querySelector('#rehearsal .book').addEventListener('click', (event) => {
  const line = event.target.closest('.book-line');
  if (!line) return;
  const index = [...document.querySelectorAll('#rehearsal .book .book-line')].indexOf(line);
  if (rangeStart === null) {
    rangeStart = index;
    notify(`已圈选起点第 ${index + 1} 句，再点一句完成圈选`);
  } else {
    const from = Math.min(rangeStart, index);
    const to = Math.max(rangeStart, index);
    const select = document.querySelector('#rehearsal .actor-pick');
    const actor = select.value;
    if (actor === '__none__') {
      notify('请先在上方选择领取的演员');
      rangeStart = null;
      return;
    }
    const book = rehearsal.claimRange(actor, from, to);
    notify(`${actor} 圈选第 ${from + 1}–${to + 1} 句，共领 ${book.length} 句`);
    rangeStart = null;
  }
});

