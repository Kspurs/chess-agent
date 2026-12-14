const { api, browse, copy } = require("../../lib/api");
const path = "/v1/meetups";
const formats = { swiss: "瑞士制", roundRobin: "循环赛", knockout: "淘汰赛" };
const roles = { host: "我发起的", visitor: "", pending: "等待审核", approved: "已报名" };
const statuses = { open: "报名中", full: "已满员", cancelled: "已取消", started: "已开始" };
const choices = ["all", "casual", "tournament", "mine"];
function display(item) {
  return {
    ...item, date: item.startsAt.replace("T", " "), state: statuses[item.status], badge: roles[item.role],
    active: item.status === "open" || item.status === "full", formatName: formats[item.format] || ""
  };
}

Page({
  data: {
    filters: ["全部", "约棋", "比赛", "我的活动"], filter: 0, city: "", items: [], busy: false,
    publishing: false, tournament: false, date: "", time: "14:00", formatIndex: 0,
    formats: Object.values(formats), error: "", notice: ""
  },

  onShow() { return this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },

  async run(task) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "", notice: "" });
    try { await task(); }
    catch (err) { this.setData({ error: err.message || "请求失败，请重试" }); }
    finally { this.setData({ busy: false }); }
  },

  refresh() {
    return this.run(async () => {
      const result = await (this.data.filter === 3 ? api(path) : browse(path));
      this.all = result.items;
      this.renderItems();
    });
  },

  renderItems() {
    const filter = choices[this.data.filter];
    const city = this.data.city.trim().toLowerCase();
    const items = (this.all || []).filter((item) => {
      if (!item.city.toLowerCase().includes(city)) return false;
      if (filter === "mine") return item.role !== "visitor";
      return item.status !== "cancelled" && item.status !== "started" && (filter === "all" || filter === item.kind);
    });
    this.setData({ items: items.map(display) });
  },

  selectFilter(event) {
    const filter = Number(event.currentTarget.dataset.index);
    this.setData({ filter, notice: "", error: "" });
    this.renderItems();
    if (filter === 3) return this.refresh();
  },
  search(event) { this.setData({ city: event.detail.value }); this.renderItems(); },
  toggleForm() { this.setData({ publishing: !this.data.publishing, error: "", notice: "" }); },
  selectKind(event) { this.setData({ tournament: event.currentTarget.dataset.kind === "tournament" }); },
  pick(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },

  save(payload, notice, id) {
    return this.run(async () => {
      const item = await api(id ? path + "/" + id : path, payload);
      this.all = [...(this.all || []).filter((x) => x.id !== item.id), item]
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      if (!id) this.setData({ publishing: false, date: "", city: "", filter: 3 });
      this.setData({ notice });
      this.renderItems();
      wx.showToast({ title: notice, icon: "none" });
    });
  },

  publish(event) {
    const { tournament, date, time, formatIndex } = this.data;
    const fields = event.detail.value;
    if (!date) { this.setData({ error: "请选择活动日期" }); return; }
    return this.save({
      ...fields, kind: tournament ? "tournament" : "casual", startsAt: date + "T" + time,
      capacity: Number(fields.capacity),
      ...(tournament ? { format: Object.keys(formats)[formatIndex], rounds: Number(fields.rounds) } : {})
    }, "已发布，请在我的活动审核报名");
  },

  apply(event) {
    const { id } = event.currentTarget.dataset;
    wx.showModal({
      title: "报名参加", editable: true, placeholderText: "给发起人看的昵称",
      success: ({ confirm, content }) => {
        if (confirm) void this.save({ action: "apply", name: content || "" }, "报名已提交，等待审核", id);
      }
    });
  },

  manage(event) {
    const { id, action, ticket } = event.currentTarget.dataset;
    const title = { cancel: "取消活动", withdraw: "撤回报名", approve: "通过报名", decline: "拒绝报名" }[action];
    wx.showModal({
      title: "确认" + title + "？",
      content: action === "approve" ? "通过后，该棋友可以查看你的联系方式。" : "",
      success: ({ confirm }) => {
        if (confirm) void this.save({ action, ...(ticket ? { ticket } : {}) }, "已" + title, id);
      }
    });
  },
  copyContact(event) { copy(event.currentTarget.dataset.contact, "联系方式已复制"); }
});
