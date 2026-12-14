import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const login = async (hash: string, bind: string | null = null) => (
  await db.query<{ id: string }>("SELECT member_wechat_login('test-app',$1,$2) AS id", [hash, bind])
).rows[0]!.id;

beforeAll(async () => {
  await db.exec(await readFile(new URL("../schema-design/member-v2.sql", import.meta.url), "utf8"));
}, 15000);
afterAll(async () => { await db.close(); });

it("preserves existing wx IDs, creates a profile and counts a day only once", async () => {
  const hash = "a".repeat(64);
  expect(await login(hash)).toBe("wx_" + hash);
  expect(await login(hash)).toBe("wx_" + hash);
  expect((await db.query("SELECT nickname FROM member_profile WHERE user_id=$1", ["wx_"+hash])).rows).toEqual([{ nickname: "棋友" }]);
  expect((await db.query("SELECT * FROM member_login_stats($1)", ["wx_"+hash])).rows).toEqual([
    { current_days: 1, longest_days: 1, total_days: 1 }
  ]);
});

it("binds an existing account without transferring an identity or replacing an existing binding", async () => {
  await db.exec("INSERT INTO member_account VALUES ('player1'), ('player2')");
  const hash = "b".repeat(64);
  expect(await login(hash, "player1")).toBe("player1");
  expect(await login(hash)).toBe("player1");
  await expect(login(hash, "player2")).rejects.toMatchObject({ code: "23505" });
  await expect(login("c".repeat(64), "player1")).rejects.toMatchObject({ code: "23505" });
  await expect(login("d".repeat(64), "not-a-member")).rejects.toMatchObject({ code: "23503" });
});

it("counts Shanghai calendar days across UTC midnight, gaps and a new month", async () => {
  await db.exec("INSERT INTO member_account VALUES ('streak')");
  for (const stamp of ["2026-01-30T15:59:59Z","2026-01-30T16:00:00Z","2026-01-31T16:00:00Z","2026-02-04T00:00:00Z"]) {
    await db.query(`INSERT INTO member_login_day VALUES ('streak', ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date, $1::timestamptz)`, [stamp]);
  }
  const stats = async (d: string) => (await db.query("SELECT * FROM member_login_stats('streak', $1)", [d])).rows[0];
  expect(await stats("2026-02-02")).toEqual({ current_days: 3, longest_days: 3, total_days: 3 });
  expect(await stats("2026-02-03")).toEqual({ current_days: 0, longest_days: 3, total_days: 3 });
  expect(await stats("2026-02-04")).toEqual({ current_days: 1, longest_days: 3, total_days: 4 });
});

it("separates members' timelines, rejects unknown videos and preserves history for archived videos", async () => {
  await db.exec(`
    INSERT INTO member_account VALUES ('alice'), ('bob');
    INSERT INTO discovery_video(video_id,platform,title,source_url) VALUES ('v1','example','Chess','https://example.org/watch');
    SELECT member_record_video('alice','v1','opened');
    SELECT member_record_video('alice','v1','opened');
    SELECT member_record_video('bob','v1','marked_watched');
    UPDATE discovery_video SET archived=true WHERE video_id='v1';
  `);
  expect((await db.query("SELECT video_id,marked_watched_at FROM member_video_history WHERE user_id='alice'")).rows)
    .toEqual([{ video_id: "v1", marked_watched_at: null }]);
  await expect(db.exec("SELECT member_record_video('alice','v1','opened')")).rejects.toMatchObject({ code: "P0002" });
  await expect(db.exec("INSERT INTO member_video_history(user_id,video_id,marked_watched_at) VALUES ('alice','missing',now())"))
    .rejects.toMatchObject({ code: "23503" });
  await db.exec("DELETE FROM member_account WHERE user_id='alice'");
  expect((await db.query("SELECT user_id FROM member_video_history WHERE video_id='v1'")).rows).toEqual([{ user_id: "bob" }]);
});

it("does not turn a copied link into a view, and preserves a manual mark when later opening the video", async () => {
  await db.exec(`INSERT INTO member_account VALUES ('viewer');
    INSERT INTO discovery_video(video_id,platform,title,source_url) VALUES ('v2','example','Lesson','https://example.org/v2');`);
  await expect(db.exec("SELECT member_record_video('viewer','v2','copied')")).rejects.toMatchObject({ code: "22023" });
  const row = async () => (await db.query("SELECT first_opened_at,last_opened_at,marked_watched_at FROM member_video_history WHERE user_id='viewer'")).rows[0];
  expect(await row()).toBeUndefined();
  await db.exec("SELECT member_record_video('viewer','v2','marked_watched')");
  const mark = await row();
  expect(mark?.first_opened_at).toBeNull();
  expect(mark?.marked_watched_at).toBeTruthy();
  await db.exec("SELECT member_record_video('viewer','v2','opened'); SELECT member_record_video('viewer','v2','marked_watched')");
  expect((await row())?.marked_watched_at).toEqual(mark?.marked_watched_at);
  expect((await row())?.first_opened_at).toBeTruthy();
});
