import { useEffect, useRef, useState, type FormEvent } from "react";
import { MapPin, Plus, RefreshCw } from "lucide-react";
import type { MeetupView } from "@chess-agent/shared-types";
import { requestJson } from "./index.js";
import "./meetups.css";

const path = "/v1/meetups";
const formats = { swiss: "瑞士制", roundRobin: "循环赛", knockout: "淘汰赛" };
const labels = { visitor: "", host: "我发起的", pending: "等待审核", approved: "已报名" };
const status = { open: "报名中", full: "已满员", cancelled: "已取消", started: "已开始" };
const filters = { all: "全部", casual: "约棋", tournament: "比赛", mine: "我的活动" };
type Filter = keyof typeof filters;
type Submit = (payload: object, message: string, id?: string) => Promise<boolean>;

function Publish({ busy, submit }: { busy: boolean; submit: Submit }) {
  const [kind, setKind] = useState<MeetupView["kind"]>("casual");
  const tournament = kind === "tournament";
  async function publish(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const ok = await submit({
      ...values, kind, capacity: Number(values.capacity),
      ...(tournament ? { rounds: Number(values.rounds) } : {})
    }, "发布成功。请在「我的活动」中审核报名。");
    if (ok) form.reset();
  }
  return <aside className="meetup-editor" id="meetup-editor">
    <h2>发起活动</h2>
    <div className="meetup-switch">
      <button aria-pressed={!tournament} onClick={() => setKind("casual")} disabled={busy}>约棋友</button>
      <button aria-pressed={tournament} onClick={() => setKind("tournament")} disabled={busy}>办比赛</button>
    </div>
    <form onSubmit={(e) => void publish(e)}>
      <fieldset disabled={busy}>
        <label className="span">活动名称<input name="title" required maxLength={60} placeholder={tournament ? "周末快棋公开赛" : "周六下午，一起下几盘"} /></label>
        <label className="span">开始时间 · 北京时间<input name="startsAt" required type="datetime-local" /></label>
        <label>城市<input name="city" maxLength={32} placeholder="上海" required /></label>
        <label>发起人昵称<input name="hostName" maxLength={24} required placeholder="棋友昵称" /></label>
        <label className="span">公共场地<input name="venue" required maxLength={120} placeholder="区、场馆名和集合点，请勿填家庭住址" /></label>
        <label>招募人数（不含发起人）<input key={kind} name="capacity" type="number" min={tournament ? 2 : 1}
          max={tournament ? 128 : 64} defaultValue={tournament ? 16 : 1} required /></label>
        <label>每局用时<input name="timeControl" required maxLength={32} defaultValue="15+10" /></label>
        {tournament && <>
          <label>赛制<select name="format">{Object.entries(formats).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>轮数<input name="rounds" type="number" min={1} max={128} required defaultValue={5} /></label>
        </>}
        <label className="span">补充说明（选填）<input name="notes" maxLength={240} placeholder="棋力要求、是否自带棋具、比赛规则等" /></label>
        <label className="span">联系方式<input name="contact" required maxLength={100} placeholder="微信号、电话或邮箱" /></label>
        <small className="span">联系方式仅你和审核通过的棋友可见。其余信息公开，请勿在其他栏填写隐私信息。</small>
        <button className="meetup-primary span" type="submit">{tournament ? "发布比赛" : "发布约棋"}</button>
      </fieldset>
    </form>
  </aside>;
}

function Listing({ item, busy, submit }: { item: MeetupView; busy: boolean; submit: Submit }) {
  const [date, time] = item.startsAt.split("T");
  const active = item.status === "open" || item.status === "full";
  const host = item.role === "host";
  const [entering, setEntering] = useState(false);
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name");
    void submit({ action: "apply", name }, "已提交报名，通过后可查看联系方式。", item.id).then((ok) => {
      if (ok) setEntering(false);
    });
  }
  return <article className="meetup-listing">
    <header>
      <time dateTime={item.startsAt + ":00+08:00"}><b>{date!.slice(5).replace("-", "/")}</b>{time}</time>
      <div>
        <small>{item.kind === "casual" ? "线下约棋" : "比赛"} · {status[item.status]} {labels[item.role] && " · " + labels[item.role]}</small>
        <h2>{item.title}</h2>
      </div>
    </header>
    <p>{item.city} · {item.venue}</p>
    <p>{date} {time} · {item.timeControl}{item.format && ` · ${formats[item.format]} · ${item.rounds} 轮`}</p>
    <p>发起人：{item.hostName} · 已确认 {item.confirmed} / {item.capacity} 人</p>
    {item.notes && <p>{item.notes}</p>}
    {item.contact && <p className="meetup-private">联系发起人：{item.contact}</p>}
    {host && item.applicants && <div className="meetup-roster">
      <strong>报名名单 · {item.applicants.length}</strong>
      {item.applicants.map(({ name, ticket, approved }) => <div key={ticket}>
        <span>{name}</span>
        {approved ? "已通过" : !active ? "未通过" : <>
          <button disabled={busy || item.status === "full"} onClick={() => void submit({ action: "approve", ticket }, "已通过报名", item.id)}>通过</button>
          <button disabled={busy} onClick={() => void submit({ action: "decline", ticket }, "已拒绝报名", item.id)}>拒绝</button>
        </>}
      </div>)}
    </div>}
    {item.role === "visitor" && item.status === "open" && (entering ?
      <form onSubmit={apply}>
        <input required name="name" aria-label="报名昵称" placeholder="给发起人看的昵称" maxLength={24} />
        <button className="meetup-primary" disabled={busy}>提交报名</button>
        <button type="button" onClick={() => setEntering(false)}>返回</button>
      </form> : <button className="meetup-primary" disabled={busy} onClick={() => setEntering(true)}>我要报名</button>)}
    {item.role !== "visitor" && active && <button disabled={busy} onClick={() => {
      const action = host ? "取消活动" : "撤回报名";
      if (window.confirm(`确认${action}「${item.title}」？`)) void submit({ action: host ? "cancel" : "withdraw" }, `已${action}`, item.id);
    }}>{host ? "取消活动" : "撤回报名"}</button>}
  </article>;
}

export function Meetups({ ready }: { ready: boolean }) {
  const [items, setItems] = useState<MeetupView[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [city, setCity] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    requestJson<{ items: MeetupView[] }>(path, undefined, controller.signal)
      .then(({ items }) => { if (!controller.signal.aborted) setItems(items); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [ready, revision]);

  const submit: Submit = async (payload, message, id) => {
    if (saving || loading || !ready) return false;
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const next = await requestJson<MeetupView>(id ? path + "/" + id : path, payload);
      setItems((old) => [...old.filter((x) => x.id !== next.id), next].sort((a,b) => a.startsAt.localeCompare(b.startsAt)));
      if (!id) { setFilter("mine"); setCity(""); }
      setNotice(message);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求失败，请刷新后重试");
      return false;
    } finally {
      setSaving(false);
      top.current?.scrollIntoView({ block: "nearest" });
    }
  };
  const visible = items.filter((x) => (filter === "mine" ? x.role !== "visitor" :
    (filter === "all" || filter === x.kind) && x.status !== "started" && x.status !== "cancelled")
    && x.city.toLowerCase().includes(city.trim().toLowerCase()));
  const busy = saving || loading || !ready;
  return <section className="meetups">
    <div className="meetup-intro">
      <h1>线下约棋与比赛</h1>
      <p>找同城棋友，或亲自办一场比赛。所有时间均为北京时间。</p>
      <button className="meetup-jump" onClick={() => document.getElementById("meetup-editor")?.scrollIntoView()}><Plus size={15} />发起活动</button>
    </div>
    <div className="meetup-columns">
      <div ref={top} className="meetup-feed">
        <div className="meetup-tools">
          <input aria-label="按城市筛选" placeholder="搜索城市" type="search" value={city} onChange={(e) => setCity(e.target.value)} />
          <button disabled={saving || !ready} onClick={() => { setNotice(""); setRevision((n) => n + 1); }}><RefreshCw size={15} />刷新</button>
        </div>
        <div className="meetup-switch">
          {(Object.keys(filters) as Filter[]).map((k) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{filters[k]}</button>)}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {(notice || loading) && <p role="status">{loading ? "正在读取活动…" : notice}</p>}
        {!loading && !error && !visible.length && <div className="meetup-empty">
          <MapPin size={52} aria-hidden="true" />
          <h2>{filter === "mine" ? "还没有参与活动" : "暂无匹配的活动"}</h2>
          <p>{filter === "mine" ? "发起或报名后，在这里查看进度。" : "换个城市看看，或发起第一场约棋。"}</p>
        </div>}
        {visible.map((item) => <Listing key={item.id} item={item} busy={busy} submit={submit} />)}
        <small>建议选择公共场地。网页通过此浏览器的登录会话管理活动，清除 Cookie 后将无法恢复管理权限。</small>
      </div>
      <Publish busy={busy} submit={submit} />
    </div>
  </section>;
}
