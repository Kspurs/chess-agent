import { useEffect, useRef, useState } from "react";
import { requestJson, type GameView } from "./index.js";
import { matchOpponent } from "./matchmaking.js";

interface Challenge {
  id: string;
  username: string;
  rated: boolean;
  variant: string;
  timeControl: string;
}

type Challenges = { incoming: Challenge[]; outgoing: Challenge[] };
type Mode = "computer" | "human" | "seek";

export function PlayLobby({ busy, color, setColor, task, openGame }: {
  busy: boolean;
  color: "white" | "black";
  setColor: (color: "white" | "black") => void;
  task: (action: () => Promise<void>) => Promise<void>;
  openGame: (game: GameView) => void;
}) {
  const [mode, setMode] = useState<Mode>("computer");
  const [level, setLevel] = useState(3);
  const [opponent, setOpponent] = useState("");
  const [minutes, setMinutes] = useState(5);
  const [increment, setIncrement] = useState(3);
  const [days, setDays] = useState(2);
  const [correspondence, setCorrespondence] = useState(false);
  const [rated, setRated] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [challenges, setChallenges] = useState<Challenges>();
  const [error, setError] = useState("");
  const operation = useRef<{ body: string; id: string }>(undefined);
  const search = useRef<AbortController>(undefined);
  const byDay = mode === "human" && correspondence;
  const tooFast = mode === "seek" && 60 * minutes + 40 * increment < 480;

  async function refresh(signal?: AbortSignal) {
    try {
      const data = await requestJson<Challenges>("/v1/challenges", undefined, signal);
      if (!signal?.aborted) { setChallenges(data); setError(""); }
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "Could not load challenges");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => { controller.abort(); search.current?.abort(); };
  }, []);

  async function join(id: string) {
    openGame(await requestJson<GameView>(`/v1/games/${encodeURIComponent(id)}/session`, {}));
  }

  async function start() {
    if (mode === "seek") {
      const controller = new AbortController();
      search.current = controller;
      setSeeking(true);
      try {
        const id = await matchOpponent({ minutes, increment, rated }, controller.signal);
        if (id) await join(id);
      } finally {
        search.current = undefined;
        setSeeking(false);
      }
      return;
    }
    const options = {
      mode, color, ...(byDay ? { daysPerTurn: days } : { initialSeconds: minutes * 60, incrementSeconds: increment }),
      ...(mode === "human" ? { opponentUsername: opponent.trim(), rated } : { computerLevel: level })
    };
    const body = JSON.stringify(options);
    if (operation.current?.body !== body) operation.current = { body, id: crypto.randomUUID() };
    const next = await requestJson<GameView>("/v1/games", { ...options, operationId: operation.current.id });
    operation.current = undefined;
    openGame(next);
  }

  function reply(id: string, action: "accept" | "decline" | "cancel") {
    void task(async () => {
      const path = "/v1/challenges/" + encodeURIComponent(id);
      if (action === "cancel") await requestJson(path + "/cancel", {});
      else await requestJson(path + "/respond", { accept: action === "accept" });
      if (action === "accept") await join(id);
      else await refresh();
    });
  }

  return <>
    <form className="feature-form" onSubmit={(event) => {
      event.preventDefault();
      if (!tooFast) void task(start);
    }}>
      <label>Opponent<select disabled={busy} value={mode} onChange={(event) => {
        const next = event.target.value as Mode;
        setMode(next);
        if (next === "seek") { setMinutes(10); setIncrement(5); }
      }}>
        <option value="computer">Lichess computer</option><option value="human">Challenge a player</option>
        <option value="seek">Random opponent</option>
      </select></label>
      {mode !== "seek" && <label>Color<select disabled={busy} value={color} onChange={(event) => setColor(event.target.value === "black" ? "black" : "white")}>
        <option value="white">White</option><option value="black">Black</option>
      </select></label>}
      {mode === "computer" && <label>Computer level<select disabled={busy} value={level} onChange={(event) => setLevel(Number(event.target.value))}>
        {Array.from({ length: 8 }, (_, index) => <option key={index}>{index + 1}</option>)}
      </select></label>}
      {mode === "human" && <>
        <label>Lichess username<input disabled={busy} value={opponent} maxLength={64} required onChange={(event) => setOpponent(event.target.value)} /></label>
        <label>Time control<select disabled={busy} value={byDay ? "days" : "clock"} onChange={(event) => setCorrespondence(event.target.value === "days")}>
          <option value="clock">Real time</option><option value="days">Correspondence</option>
        </select></label>
      </>}
      {byDay ? <label>Days per turn<input type="number" min="1" max="14" required disabled={busy} value={days}
        onChange={(event) => setDays(Number(event.target.value))} /></label> : <>
        <label>Minutes<input type="number" min="1" max="180" required disabled={busy} value={minutes}
          onChange={(event) => setMinutes(Number(event.target.value))} /></label>
        <label>Increment (s)<input type="number" min="0" max="60" required disabled={busy} value={increment}
          onChange={(event) => setIncrement(Number(event.target.value))} /></label>
      </>}
      {mode !== "computer" && <label>Rating<select disabled={busy} value={rated ? "rated" : "casual"} onChange={(event) => setRated(event.target.value === "rated")}>
        <option value="casual">Casual</option><option value="rated">Rated</option>
      </select></label>}
      {tooFast && <p role="alert">Choose a rapid or classical clock such as 10+5.</p>}
      {seeking ? <>
        <p role="status">Finding an opponent…</p>
        <button type="button" onClick={() => search.current?.abort()}>Cancel search</button>
      </> : <button disabled={busy || tooFast || (mode === "human" && !opponent.trim())} type="submit">
        {mode === "seek" ? "Find opponent" : mode === "human" ? "Send challenge" : `Start ${minutes}+${increment} game`}
      </button>}
    </form>
    <section className="recent-games">
      <div className="card-actions"><h2>Challenges</h2>
        <button disabled={busy} onClick={() => void task(() => refresh())}>Refresh challenges</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {challenges && !challenges.incoming.length && !challenges.outgoing.length && <p>No pending challenges.</p>}
      {(["incoming", "outgoing"] as const).map((direction) => challenges?.[direction].map((challenge) =>
        <div className="card-actions challenge" key={challenge.id}>
          <span>{direction === "incoming" ? "From" : "To"} {challenge.username} · {challenge.timeControl} · {challenge.variant} · {challenge.rated ? "Rated" : "Casual"}</span>
          {direction === "incoming" ? <>
            {challenge.variant === "standard" && <button disabled={busy} onClick={() => reply(challenge.id, "accept")}>Accept</button>}
            <button disabled={busy} onClick={() => reply(challenge.id, "decline")}>Decline</button>
          </> : <button disabled={busy} onClick={() => reply(challenge.id, "cancel")}>Withdraw</button>}
        </div>
      ))}
    </section>
  </>;
}
