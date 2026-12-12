const el = (id) => document.getElementById(id);
const labels = { up: "可用", down: "不可用", unknown: "待确认", unconfigured: "未配置" };
const local = (date) => date ? new Date(date).toLocaleTimeString("zh-CN", { hour12: false }) : "—";
let token = "";
let snapshot;
let timer;
let active;

function warn(message) {
  el("warning").textContent = message;
  el("warning").hidden = !message;
}

function render() {
  const { services, checkedAt, intervalSeconds, historyLimit } = snapshot;
  const count = (state) => services.filter((s) => s.state === state).length;
  el("total").textContent = services.length;
  el("up").textContent = count("up");
  el("down").textContent = count("down");
  el("other").textContent = count("unknown") + " / " + count("unconfigured");
  el("time").textContent = "最近检查 " + local(checkedAt) + " · 每 " + intervalSeconds + " 秒采样";
  el("history").textContent = "最近 " + historyLimit + " 次检查";
  el("rows").replaceChildren();
  for (const service of services) {
    if (el("filter").value !== "all" && service.state !== el("filter").value) continue;
    const row = el("row").content.cloneNode(true);
    const set = (selector, value) => { row.querySelector(selector).textContent = value; };
    set("strong", service.name);
    set("small", service.detail);
    set(".badge", labels[service.state]);
    row.querySelector(".badge").classList.add(service.state);
    set(".duration", service.latencyMs === null ? "—" : service.latencyMs + " ms");
    set(".percent", service.availabilityPercent === null ? "—" : service.availabilityPercent + "%");
    set("time", local(service.checkedAt));
    for (let i = 0; i < historyLimit; i++) {
      const mark = document.createElement("i");
      const point = service.history[i + service.history.length - historyLimit];
      if (point) {
        mark.className = point.state;
        mark.title = new Date(point.checkedAt).toLocaleString("zh-CN") + " · " + labels[point.state];
      }
      row.querySelector(".bars").append(mark);
    }
    el("rows").append(row);
  }
}

function logout() {
  clearTimeout(timer);
  active?.abort();
  token = "";
  snapshot = undefined;
  el("panel").hidden = el("logout").hidden = true;
  el("login").hidden = false;
  el("rows").replaceChildren();
  el("token").value = "";
  warn("");
}

async function refresh() {
  clearTimeout(timer);
  active?.abort();
  const controller = active = new AbortController();
  el("refresh").disabled = true;
  try {
    const response = await fetch("/v1/system/status", {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      cache: "no-store", redirect: "error"
    });
    if (response.status === 401) {
      logout();
      warn("监控令牌无效，请重新输入。");
      return;
    }
    if (!response.ok) throw new Error();
    snapshot = await response.json();
    el("login").hidden = true;
    el("token").value = "";
    el("panel").hidden = el("logout").hidden = false;
    warn(snapshot.stale ? "尚未收到最新采样，当前状态待确认。" :
      snapshot.historyWritable ? "" : "历史数据写入失败，监控重启后可能丢失记录。");
    render();
  } catch {
    if (controller.signal.aborted) return;
    warn(snapshot ? "无法连接监控服务，以下为上次结果，可能已过期。" : "无法连接监控服务，请重试。");
    if (snapshot) {
      snapshot.services.forEach((service) => { service.state = "unknown"; service.latencyMs = null; });
      render();
    }
  } finally {
    if (controller === active) {
      el("refresh").disabled = false;
      if (snapshot) timer = setTimeout(refresh, snapshot.intervalSeconds * 1000);
    }
  }
}

el("login").addEventListener("submit", (event) => {
  event.preventDefault();
  token = el("token").value.trim();
  refresh();
});
el("filter").addEventListener("change", render);
el("refresh").addEventListener("click", refresh);
el("logout").addEventListener("click", logout);
