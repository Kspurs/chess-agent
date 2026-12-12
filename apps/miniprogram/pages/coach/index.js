const { api } = require("../../lib/api");

Page({
  data: { question: "", messages: [], busy: false, error: "", reviewing: false, variationStep: 0 },

  onLoad(options) {
    if (!options.job) return;
    const ply = options.ply === undefined ? undefined : Number(options.ply);
    this.context = { jobId: options.job, ...(Number.isSafeInteger(ply) ? { ply } : {}) };
    const step = Number(options.variationStep);
    if (this.context.ply !== undefined && Number.isSafeInteger(step) && step > 0) this.context.variationStep = step;
    this.setData({ reviewing: true, variationStep: this.context.variationStep || 0 });
  },

  input(event) { this.setData({ question: event.detail.value }); },

  async send() {
    const message = this.data.question.trim();
    if (!message || this.data.busy) return;
    const previous = this.data.messages;
    this.setData({ busy: true, question: "", error: "", messages: [...previous, { id: previous.length, role: "你", text: message }] });
    try {
      const response = await api("/v1/agent/runs", {
        message, ...(this.sessionId ? { sessionId: this.sessionId } : {}), ...(this.context ? { review: this.context } : {})
      });
      this.sessionId = response.sessionId;
      this.setData({ messages: [...this.data.messages, { id: this.data.messages.length, role: "教练", text: response.result.message }] });
    } catch (error) {
      this.setData({ messages: previous, question: message, error: error.message });
    } finally { this.setData({ busy: false }); }
  }
});
