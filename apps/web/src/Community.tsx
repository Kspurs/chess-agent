import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowBigDown, ArrowBigUp, ArrowLeft, ArrowUpRight, MapPin, MessageSquare, MessagesSquare, Plus, RefreshCw, Search, Star } from "lucide-react";
import { communityTopics, type CommunityFeed, type ContributionView, type PostView, type ThreadView } from "@chess-agent/shared-types";
import { requestJson } from "./index.js";
import "./community.css";

const path = "/v1/community/posts";
const threadId = () => /^#discover\/([a-f0-9-]{36})$/i.exec(window.location.hash)?.[1];
const time = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const tabs = { hot: "热门", new: "最新", mine: "我的帖子", saved: "收藏" };
type Tab = keyof typeof tabs;
type Write = (payload: object, id?: string) => Promise<boolean>;

function Votes({ item, busy, send }: { item: ContributionView; busy: boolean; send: (vote: number) => void }) {
  return <span className="vote-box">
    <button aria-label="赞同" disabled={busy} aria-pressed={item.vote === 1} onClick={() => send(item.vote === 1 ? 0 : 1)}><ArrowBigUp size={18} /></button>
    <b>{item.score}</b>
    <button aria-label="反对" disabled={busy} aria-pressed={item.vote === -1} onClick={() => send(item.vote === -1 ? 0 : -1)}><ArrowBigDown size={18} /></button>
  </span>;
}

function Thread({ post, busy, write }: { post: ThreadView; busy: boolean; write: Write }) {
  const [parent, setParent] = useState<ContributionView>();
  const input = useRef<HTMLTextAreaElement>(null);
  async function reply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await write({ action: "comment", parentId: parent?.id, text: input.current?.value }, post.id)) {
      form.reset();
      setParent(undefined);
    }
  }
  return <section className="discussion" aria-label="评论区">
    <h3>讨论 · {post.commentCount}</h3>
    {parent && <div className="reply-target">回复 {parent.author} <button onClick={() => setParent(undefined)}>取消回复</button></div>}
    <form onSubmit={(e) => void reply(e)}>
      <textarea aria-label="评论内容" ref={input} rows={3} maxLength={800} required disabled={busy} placeholder="说说你的思路…" />
      <button className="accent" disabled={busy}>{parent ? "发布回复" : "发表评论"}</button>
    </form>
    {post.comments.map((c) => <div className="reply" key={c.id} style={{ marginLeft: Math.min(c.depth, 4) * 14 }}>
      {c.deleted ? <small>评论已删除</small> : <>
        <small>{c.author}{c.mine && "（我）"}{c.replyTo && " 回复 " + c.replyTo} · {time.format(new Date(c.createdAt))}</small>
        <p>{c.text}</p>
        <footer>
          <Votes item={c} busy={busy} send={(vote) => void write({ action: "vote", vote, commentId: c.id }, post.id)} />
          <button disabled={busy} onClick={() => { setParent(c); input.current?.focus(); }}>回复</button>
          {c.mine && <button disabled={busy} onClick={() => {
            if (window.confirm("删除这条评论？已有回复将保留。")) {
              void write({ action: "delete", commentId: c.id }, post.id);
              if (parent?.id === c.id) setParent(undefined);
            }
          }}>删除</button>}
        </footer>
      </>}
    </div>)}
  </section>;
}

export function Community({ ready }: { ready: boolean }) {
  const [tab, setTab] = useState<Tab>("hot");
  const [topic, setTopic] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [feed, setFeed] = useState<CommunityFeed>();
  const [thread, setThread] = useState<ThreadView>();
  const [postId, setPostId] = useState(threadId);
  const [composing, setComposing] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  function reload() { setRevision((n) => n + 1); }
  useEffect(() => {
    function navigate() {
      setComposing(false);
      setThread(undefined);
      setPostId(threadId());
      top.current?.scrollIntoView({ block: "start" });
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  function switchFeed() {
    setComposing(false);
    setPage(0);
    reload();
  }
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ sort: tab === "hot" ? "hot" : "new", offset: String(page * 20) });
    if (tab === "mine" || tab === "saved") params.set("scope", tab);
    if (topic) params.set("topic", topic);
    if (query) params.set("q", query);
    setBusy(true);
    setError("");
    const load = postId
      ? requestJson<ThreadView>(path + "/" + postId, undefined, controller.signal)
        .then((result) => { if (!controller.signal.aborted) setThread(result); })
      : requestJson<CommunityFeed>(path + "?" + params, undefined, controller.signal)
        .then((result) => { if (!controller.signal.aborted) setFeed(result); });
    load
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [ready, topic, tab, query, page, revision, postId]);

  async function run(task: () => Promise<void>) {
    if (!ready || busy) return false;
    setBusy(true);
    setError("");
    try { await task(); return true; }
    catch (err) { setError(err instanceof Error ? err.message : "请求未成功"); return false; }
    finally { setBusy(false); }
  }
  const write: Write = (payload, id) => run(async () => {
    const result = await requestJson<ThreadView | { deleted: true }>(id ? path + "/" + id : path, payload);
    if ("deleted" in result) {
      setPage(0);
      if (postId) window.location.replace("#discover");
      else reload();
      return;
    }
    if (!id) {
      window.location.hash = "discover/" + result.id;
    } else if (thread && threadId() === id) {
      setThread(result);
    } else if (feed) {
      const items = feed.items.map((p) => p.id === id ? { ...p, vote: result.vote, score: result.score, saved: result.saved } : p);
      setFeed({ ...feed, items: tab === "saved" ? items.filter((p) => p.saved) : items });
    }
  });
  function postCard(p: PostView) {
    return <article key={p.id} className="post-card">
      <small><strong>{p.topic}</strong> · {p.author}{p.mine && "（我）"} · {time.format(new Date(p.createdAt))}</small>
      <h2>{thread ? p.title : <a href={"#discover/" + p.id}>{p.title}</a>}</h2>
      <p>{p.text}</p>
      <footer>
        <Votes item={p} busy={busy} send={(vote) => void write({ action: "vote", vote }, p.id)} />
        {!thread && <button disabled={busy} onClick={() => { window.location.hash = "discover/" + p.id; }}><MessageSquare size={15} />{p.commentCount} 条评论</button>}
        <button disabled={busy} aria-pressed={p.saved} onClick={() => void write({ action: "save", saved: !p.saved }, p.id)}>
          <Star size={15} fill={p.saved ? "currentColor" : "none"} />{p.saved ? "已收藏" : "收藏"}
        </button>
        {p.mine && <button disabled={busy} onClick={() => {
          if (window.confirm("删除帖子和全部评论？此操作无法撤销。")) void write({ action: "delete" }, p.id);
        }}>删除帖子</button>}
      </footer>
      {thread && <Thread post={thread} write={write} busy={busy} />}
    </article>;
  }
  return <section className="community">
    <div className="community-title">
      <div><h1>棋友社区</h1><small>{feed?.viewer && feed.viewer + " · "}讨论棋局，分享你的下一步</small></div>
      {postId ? <button className="accent" disabled={!ready || busy} onClick={reload}>刷新讨论</button> :
      <button className="accent" disabled={!ready || busy} onClick={() => {
        setComposing(!composing); setThread(undefined); setError("");
      }}>{composing ? "取消发帖" : <><Plus size={16} />发帖</>}</button>}
    </div>
    <div className="community-grid">
      <div ref={top} className="community-feed">
        {error && <div className="error" role="alert">{error}</div>}
        {composing && <form className="post-card composer" onSubmit={(e) => {
          e.preventDefault();
          void write(Object.fromEntries(new FormData(e.currentTarget)));
        }}>
          <select aria-label="发帖版块" name="topic" defaultValue={topic || communityTopics[0]}>
            {communityTopics.map((t) => <option key={t}>{t}</option>)}
          </select>
          <input name="title" aria-label="帖子标题" placeholder="想和棋友讨论什么？" required maxLength={100} />
          <textarea name="text" placeholder="补充棋局背景、走法或你的看法…" aria-label="帖子正文" rows={6} required maxLength={4000} />
          <small>内容公开，请勿发布私人联系方式或正在进行的对局求助。</small>
          <button className="accent" disabled={busy}>发布帖子</button>
        </form>}
        {postId ? <>
          <a className="back" href="#discover"><ArrowLeft size={15} /> 返回帖子列表</a>
          {thread ? postCard(thread) : busy && <small role="status">正在读取讨论…</small>}
        </> : !composing && <>
          <form className="community-search" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); switchFeed(); }}>
            <input type="search" maxLength={80} value={search} placeholder="搜索标题或正文" aria-label="搜索帖子" onChange={(e) => setSearch(e.target.value)} />
            <button disabled={busy}><Search size={15} />搜索</button>
            {query && <button type="button" onClick={() => { setQuery(""); setSearch(""); switchFeed(); }}>清除</button>}
          </form>
          <div className="community-tabs">
            {(Object.keys(tabs) as Tab[]).map((t) => <button key={t} disabled={busy} aria-pressed={t === tab} onClick={() => {
              setTab(t); switchFeed();
            }}>{tabs[t]}</button>)}
            <button disabled={busy} aria-label="刷新" onClick={reload}><RefreshCw size={15} /><span>刷新</span></button>
          </div>
          {topic && <button className="back" disabled={busy} onClick={() => { setTopic(""); switchFeed(); }}>{topic} ×</button>}
          {busy && <small role="status">正在更新…</small>}
          {feed?.items.map(postCard)}
          {!busy && !error && feed && !feed.items.length && <div className="community-empty">
            <MessagesSquare size={52} aria-hidden="true" />
            <h2>{tab === "saved" ? "还没有收藏" : "这里还没有帖子"}</h2>
            <p>{tab === "saved" ? "点击帖子下的星标，随时回来继续看。" : "试试其他版块，或分享一盘让你印象深刻的棋。"}</p>
          </div>}
          <div className="community-tabs">
            {page > 0 && <button disabled={busy} onClick={() => setPage(page - 1)}>上一页</button>}
            {feed?.more && <button disabled={busy} onClick={() => setPage(page + 1)}>下一页</button>}
          </div>
        </>}
      </div>
      <aside>
        <a href="#meetups" className="community-local"><b><MapPin size={18} />线下约棋与比赛<ArrowUpRight size={16} /></b><span>在同城棋盘前见面</span></a>
        {!postId && !composing && <div className="topic-rail">
          <strong>讨论版块</strong>
          {["", ...communityTopics].map((t) => <button key={t} disabled={busy} aria-pressed={t === topic} onClick={() => {
            setTopic(t); switchFeed();
          }}>{t || "全部帖子"}</button>)}
        </div>}
      </aside>
    </div>
  </section>;
}
