const { apiBaseUrl } = require("../../config");

Page({
  data: { lessons: [], lesson: null, lessonIndex: 0, step: 0, fen: "", lastMove: "", loading: false, error: "" },

  onLoad() {
    this.loadLessons();
  },

  loadLessons() {
    if (this.data.loading) return;
    const showError = () => this.setData({ error: "开局暂时无法加载，请重试。" });
    this.setData({ loading: true, error: "" });
    wx.request({
      url: `${apiBaseUrl}/v1/openings`,
      timeout: 10000,
      success: ({ statusCode, data }) => {
        if (statusCode !== 200 || !Array.isArray(data?.items) || !data.items.length) {
          showError();
          return;
        }
        this.setData({ lessons: data.items });
        this.showStep(0, 0);
      },
      fail: showError,
      complete: () => this.setData({ loading: false })
    });
  },

  selectLesson(event) {
    this.showStep(Number(event.detail.value), 0);
  },

  moveStep(event) {
    this.showStep(this.data.lessonIndex, this.data.step + Number(event.currentTarget.dataset.delta));
  },

  showStep(lessonIndex, step) {
    const lesson = this.data.lessons[lessonIndex];
    const position = lesson?.positions[step];
    if (!position) return;
    this.setData({
      lessonIndex, lesson, step,
      fen: position.fen, lastMove: position.uci || "",
      moveLabel: position.san || "初始局面"
    });
  }
});
