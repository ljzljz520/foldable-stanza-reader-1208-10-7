// A reader view owns one independent fold state. Two views over the same
// volume (single-page preview and whole-volume overview) never share state:
// collapsing a stanza in one leaves the other untouched. Copy and jump always
// go back to the volume's canonical bytes, so folds cannot alter the text.

export class ReaderView {
  constructor(volume, name) {
    this.volume = volume;
    this.name = name;
    this.collapsed = new Set();
    this.savedAnchors = [];
  }

  isCollapsed(id) {
    return this.collapsed.has(id);
  }

  collapse(id) {
    this.collapsed.add(id);
    return this;
  }

  expand(id) {
    this.collapsed.delete(id);
    return this;
  }

  toggle(id) {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    return this;
  }

  expandAll() {
    this.collapsed.clear();
    return this;
  }

  // Pin the stanza as it currently stands. The anchor survives later splits
  // and keeps pointing at the historical revision.
  saveAnchor(id, note = '') {
    const anchor = this.volume.anchor(id, this.volume.current, note);
    this.savedAnchors.push(anchor);
    return anchor;
  }

  copyStanza(id) {
    return this.volume.stanzaText(id);
  }

  copyAll() {
    return this.volume.copyAll();
  }

  copyExcerpt(anchor) {
    return this.volume.excerpt(anchor).text();
  }

  // Resolve a stanza's last line against the volume; the fold state does not
  // affect the returned canonical byte range.
  jumpToLastLine(id) {
    return this.volume.lastLineRange(id);
  }

  snapshot() {
    return { name: this.name, collapsed: [...this.collapsed].sort((a, b) => a - b) };
  }
}
