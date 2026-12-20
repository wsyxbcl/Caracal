// A virtual grid of tiles: only the rows on screen and one screen ahead exist
// in the DOM, so a table of 50,000 files costs the same as one of 50. It
// scrolls inside its own container with nothing sticky or fixed inside it,
// which keeps scrolling on the compositor where the page renders in software
// (RocksBeGone's scroll-lag fix).

export class VirtualGrid {
    /// `prepare(from, to)` runs before a redraw of tiles `from..to`, so their
    /// data can be fetched in one go; `render(index)` returns a tile's HTML;
    /// `onRange(onScreen, ahead)` gets the indices on screen and those one
    /// screen below, after each redraw.
    constructor(scroller, { minTile, gap, meta, prepare, render, onRange }) {
        this.scroller = scroller;
        this.minTile = minTile;
        this.gap = gap;
        this.meta = meta; // height of a tile below its 4:3 picture
        this.prepare = prepare;
        this.render = render;
        this.onRange = onRange;
        this.count = 0;
        this.range = null;
        this.spacer = document.createElement("div");
        this.spacer.className = "rv-grid-spacer";
        this.rows = document.createElement("div");
        this.rows.className = "rv-grid-rows";
        this.spacer.append(this.rows);
        scroller.replaceChildren(this.spacer);
        let pending = false;
        scroller.addEventListener(
            "scroll",
            () => {
                if (pending) return;
                pending = true;
                requestAnimationFrame(() => {
                    pending = false;
                    this.update();
                });
            },
            { passive: true },
        );
        new ResizeObserver(() => this.layout()).observe(scroller);
    }

    get tileWidth() {
        return this.tileW || this.minTile;
    }

    setCount(count, { keepScroll = false } = {}) {
        this.count = count;
        if (!keepScroll) this.scroller.scrollTop = 0;
        this.layout();
    }

    layout() {
        // The spacer's margin is the grid's inset, so its width is the room.
        const width = this.spacer.clientWidth;
        if (!width) return;
        this.cols = Math.max(1, Math.floor((width + this.gap) / (this.minTile + this.gap)));
        this.tileW = (width - this.gap * (this.cols - 1)) / this.cols;
        this.rowH = Math.round((this.tileW * 3) / 4 + this.meta + this.gap);
        const rows = Math.ceil(this.count / this.cols);
        this.spacer.style.height = `${Math.max(0, rows * this.rowH - this.gap)}px`;
        this.rows.style.gridTemplateColumns = `repeat(${this.cols}, minmax(0, 1fr))`;
        this.rows.style.gap = `${this.gap}px`;
        this.update(true);
    }

    /// Redraw the rows in view; `force` also when the range has not moved
    /// (the tiles' content changed).
    update(force = false) {
        if (!this.rowH) return;
        const top = this.scroller.scrollTop;
        const height = this.scroller.clientHeight;
        const first = Math.max(0, Math.floor(top / this.rowH) - 1);
        const last = Math.min(Math.ceil(this.count / this.cols), Math.ceil((top + height) / this.rowH) + 1);
        const key = `${first}:${last}:${this.cols}`;
        if (!force && key === this.range) return;
        this.range = key;
        this.rows.style.top = `${first * this.rowH}px`;
        const from = first * this.cols;
        const to = Math.min(this.count, last * this.cols);
        this.prepare(from, to);
        let html = "";
        for (let i = from; i < to; i++) html += this.render(i);
        this.rows.innerHTML = html;
        // On screen first, then one screen further down for the decoder to get
        // ahead of the scroll.
        const visibleFrom = Math.floor(top / this.rowH) * this.cols;
        const visibleTo = Math.min(this.count, Math.ceil((top + height) / this.rowH) * this.cols);
        const aheadTo = Math.min(this.count, Math.ceil((top + 2 * height) / this.rowH) * this.cols);
        this.onRange([visibleFrom, visibleTo], [visibleTo, aheadTo]);
    }

    /// Scroll just enough to show tile `index`.
    reveal(index) {
        if (!this.rowH) return;
        const row = Math.floor(index / this.cols);
        const top = row * this.rowH;
        const bottom = top + this.rowH - this.gap;
        if (top < this.scroller.scrollTop) this.scroller.scrollTop = top;
        else if (bottom > this.scroller.scrollTop + this.scroller.clientHeight) {
            this.scroller.scrollTop = bottom - this.scroller.clientHeight;
        }
    }

    tileAt(index) {
        return this.rows.querySelector(`[data-pos="${index}"]`);
    }
}

// One row or column of fixed-size thumbnails. Keep buttons in place while
// images arrive so that scrolling and keyboard focus survive cache updates.
export class Filmstrip {
    constructor(root, read, paint, request) {
        this.root = root;
        this.track = root.firstElementChild;
        this.read = read;
        this.paint = paint;
        this.request = request;
        this.position = "bottom";
        try {
            const value = localStorage.getItem("caracal.review.film");
            if (["left", "off"].includes(value)) this.position = value;
        } catch {}
        this.schedule = () => {
            this.frame ??= requestAnimationFrame(() => {
                this.frame = null;
                this.draw();
            });
        };
        root.addEventListener("scroll", this.schedule);
        new ResizeObserver(this.schedule).observe(root);
    }

    move(position) {
        this.position = position;
        try { localStorage.setItem("caracal.review.film", position); } catch {}
        this.clear();
    }

    clear() {
        this.current = null;
        this.track.replaceChildren();
        this.visible = new Map();
    }

    update(length, current, selected) {
        this.root.parentElement.dataset.position = this.position;
        this.root.hidden = this.position === "off";
        this.length = length;
        this.selected = selected;
        if (this.current !== current) this.reveal = true;
        this.current = current;
        this.schedule();
    }

    draw() {
        if (this.current == null || this.root.hidden) return;
        const vertical = this.position === "left";
        const step = vertical ? 82 : 108;
        const size = vertical ? this.root.clientHeight : this.root.clientWidth;
        if (!size) return;
        const scroll = vertical ? "scrollTop" : "scrollLeft";
        this.track.style.cssText = (vertical ? "height:" : "width:") + this.length * step + "px";
        if (this.reveal) {
            this.root[scroll] = (this.current + 0.5) * step - size / 2;
            this.reveal = false;
        }
        const start = Math.max(0, Math.floor(this.root[scroll] / step) - 2);
        const records = this.read(start, Math.min(this.length, start + Math.ceil(size / step) + 5));
        for (const [pos, item] of this.visible) {
            if (pos >= start && pos < start + records.length) continue;
            item.button.remove();
            this.visible.delete(pos);
        }
        records.forEach((record, i) => {
            const pos = start + i;
            if (!this.visible.has(pos)) {
                const button = document.createElement("button");
                button.type = "button";
                button.dataset.frame = pos;
                button.style[vertical ? "top" : "left"] = pos * step + "px";
                button.title = record.name;
                button.setAttribute("aria-label", record.name);
                this.track.append(button);
                this.visible.set(pos, { button });
            }
            const item = this.visible.get(pos);
            item.button.setAttribute("aria-current", String(pos === this.current));
            item.button.setAttribute("aria-pressed", String(this.selected.has(record.index)));
            const html = this.paint(record);
            if (item.html !== html) item.button.innerHTML = item.html = html;
        });
        this.request(records.map(r => r.media), this.schedule);
    }
}
