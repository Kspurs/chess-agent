const { browse } = require("../../lib/api");

Page({
  data: {
    lessons: [], lesson: null, lessonIndex: 0, step: 0, fen: "", lastMove: "",
    loading: false, error: "", lines: [], lineIndex: 0, loadingLine: false, lineError: ""
  },

  onLoad() { this.loadLessons(); },
  onUnload() { this.requestId++; },

  async loadLessons() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: "" });
    try {
      const { items } = await browse("/v1/openings");
      if (!items?.length) throw new Error("Empty library");
      this.lessons = items;
      this.setData({ lessons: items.map((item) => item.nameZh) });
      await this.openFamily(0);
    } catch {
      this.setData({ error: "开局暂时无法加载，请重试。" });
    } finally {
      this.setData({ loading: false });
    }
  },

  selectLesson(event) { return this.openFamily(Number(event.detail.value)); },
  retryLines() { return this.openFamily(this.data.lessonIndex); },

  async openFamily(lessonIndex) {
    const lesson = this.lessons[lessonIndex];
    const requestId = this.requestId = (this.requestId || 0) + 1;
    this.setData({ lessonIndex, lesson, lines: [], lineIndex: 0, loadingLine: true, lineError: "", note: "" });
    this.showStep(0);
    try {
      const { items } = await browse("/v1/openings/lines?family=" + encodeURIComponent(lesson.id));
      if (this.requestId !== requestId) return;
      const example = lesson.positions.slice(1).map((p) => p.san).join(" ");
      const note = items.find((line) => line.moves === example)?.note || "";
      this.routes = [{ ...lesson, moves: example, note }, ...items.filter((line) => line.moves !== example)];
      const lines = this.routes.map((line, i) => {
        const name = i ? line.name.slice(lesson.name.length).replace(/^[:,] /, "") || lesson.nameZh : "入门路线";
        return line.eco + " · " + name + " · " + line.moves;
      });
      this.setData({ lines, note });
    } catch {
      if (this.requestId === requestId) this.setData({ lineError: "变例加载失败，点此重试" });
    } finally {
      if (this.requestId === requestId) this.setData({ loadingLine: false });
    }
  },

  async selectLine(event) {
    const lineIndex = Number(event.detail.value);
    const line = this.routes[lineIndex];
    const requestId = ++this.requestId;
    this.setData({ loadingLine: true });
    try {
      const positions = lineIndex === 0 ? line.positions :
        (await browse("/v1/openings/replay?moves=" + encodeURIComponent(line.moves))).positions;
      if (this.requestId !== requestId) return;
      this.setData({ lineIndex, note: line.note || "", lesson: { ...this.lessons[this.data.lessonIndex], eco: line.eco, positions } });
      this.showStep(positions.length - 1);
    } catch {
      if (this.requestId === requestId) wx.showToast({ title: "路线加载失败，请重试", icon: "none" });
    } finally {
      if (this.requestId === requestId) this.setData({ loadingLine: false });
    }
  },

  moveStep(event) { this.showStep(this.data.step + Number(event.currentTarget.dataset.delta)); },
  jump(event) { this.showStep(Number(event.currentTarget.dataset.ply)); },
  showStep(step) {
    const position = this.data.lesson?.positions[step];
    if (!position) return;
    this.setData({ step, fen: position.fen, lastMove: position.uci || "", moveLabel: position.san || "初始局面" });
  }
});
