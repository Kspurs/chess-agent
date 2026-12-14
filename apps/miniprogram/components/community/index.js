const { api, browse } = require("../../lib/api");
const path = "/v1/community/posts";
const tabs = ["热门", "最新", "我的帖子", "收藏"];
const stamp = (iso) => new Date(Date.parse(iso) + 28800000).toISOString().slice(5, 16).replace("T", " ");
function display(item) {
  return { ...item, date: stamp(item.createdAt) };
}
function detail(post) {
  return { ...display(post), comments: post.comments.map((entry) => ({
    ...display(entry), indent: Math.min(entry.depth, 4) * 22
  })) };
}

Component({
  options: { styleIsolation: "apply-shared" },
  data: {
    tabs, tab: 0, sections: ["全部版块"], section: 0, topics: [], chosen: 0, query: "", search: "",
    items: [], offset: 0, more: false, viewer: "", thread: null, composing: false,
    busy: false, error: "", comment: "", parent: null
  },
  lifetimes: {
    attached() { void this.refresh(); }
  },
  methods: {
    async run(task) {
      if (this.data.busy) return;
      this.setData({ busy: true, error: "" });
      try { await task(); }
      catch (error) {
        this.setData({ error: error.message || "加载失败，请重试" });
        wx.showToast({ title: this.data.error, icon: "none" });
      } finally { this.setData({ busy: false }); }
    },
    async load() {
      const { tab, sections, section, search, offset } = this.data;
      let url = path + "?sort=" + (tab === 0 ? "hot" : "new") + "&offset=" + offset;
      if (section) url += "&topic=" + encodeURIComponent(sections[section]);
      if (search) url += "&q=" + encodeURIComponent(search);
      if (tab > 1) url += "&scope=" + (tab === 2 ? "mine" : "saved");
      const feed = await (tab > 1 ? api(url) : browse(url));
      this.setData({
        items: feed.items.map(display), topics: feed.topics, sections: ["全部版块", ...feed.topics],
        viewer: feed.viewer || "", more: feed.more
      });
    },
    refresh() { return this.run(() => this.load()); },
    select(event) {
      if (this.data.busy) return;
      const field = event.currentTarget.dataset.field;
      const value = Number(event.currentTarget.dataset.value ?? event.detail.value);
      this.setData({ [field]: value, ...(field === "offset" ? {} : { offset: 0 }) });
      return this.refresh();
    },
    type(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
    searchPosts() {
      if (this.data.busy) return;
      this.setData({ search: this.data.query.trim(), offset: 0 });
      return this.refresh();
    },
    compose() { this.setData({ composing: true, chosen: Math.max(0, this.data.section - 1), error: "" }); },
    back() {
      this.setData({ composing: false, thread: null, comment: "", parent: null, error: "" });
      return this.refresh();
    },
    open(event) {
      if (this.data.thread && !event.currentTarget.dataset.refresh) return;
      const id = event.currentTarget.dataset.id;
      return this.run(async () => {
        const thread = detail(await browse(path + "/" + id));
        const parent = thread.comments.find((c) => c.id === this.data.parent?.id && !c.deleted);
        this.setData({ thread, parent: parent || null });
        if (!event.currentTarget.dataset.refresh) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      });
    },
    publish(event) {
      const { title, text } = event.detail.value;
      return this.run(async () => {
        const post = await api(path, { title, text, topic: this.data.topics[this.data.chosen] });
        this.setData({ thread: detail(post), viewer: post.author, composing: false, offset: 0 });
        wx.showToast({ title: "已发布", icon: "success" });
      });
    },
    reply(event) {
      const parent = this.data.thread.comments.find((c) => c.id === event.currentTarget.dataset.id);
      this.setData({ parent: parent || null });
    },
    submitComment() {
      const { parent, comment, thread } = this.data;
      return this.change(thread.id, { action: "comment", text: comment, parentId: parent ? parent.id : null });
    },
    interact(event) {
      const { id, action, commentId, value } = event.currentTarget.dataset;
      const payload = { action, ...(commentId ? { commentId } : {}) };
      if (action === "delete") {
        wx.showModal({
          title: commentId ? "删除这条评论？" : "删除帖子和全部评论？",
          content: commentId ? "已有回复将保留。" : "删除后不可恢复。",
          success: ({ confirm }) => { if (confirm) void this.change(id, payload); }
        });
        return;
      }
      if (action === "vote") payload.vote = Number(value);
      if (action === "save") payload.saved = value === true || value === "true";
      return this.change(id, payload);
    },
    change(id, payload) {
      return this.run(async () => {
        const result = await api(path + "/" + id, payload);
        if (result.deleted) {
          this.setData({ thread: null, offset: 0, parent: null, comment: "" });
          await this.load();
        } else if (this.data.thread) {
          this.setData({ thread: detail(result) });
          if (payload.action === "comment") this.setData({ comment: "", parent: null });
          if (payload.action === "delete" && this.data.parent?.id === payload.commentId) this.setData({ parent: null });
        } else {
          const items = this.data.items.map((item) => item.id === id
            ? { ...item, vote: result.vote, score: result.score, saved: result.saved } : item);
          this.setData({ items: this.data.tab === 3 ? items.filter((item) => item.saved) : items });
        }
      });
    }
  }
});
