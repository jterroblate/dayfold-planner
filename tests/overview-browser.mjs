import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { createApp } from "../server/index.mjs";

test("五天平铺显示全部课程、待确认原文、精确日期和跨日，七天切换与手机横滑", async (t) => {
  process.env.PLANNER_NOTIFICATIONS = "off";
  const dataDir = await mkdtemp(join(tmpdir(), "dayfold-overview-"));
  const credentials = {
    password: randomUUID(),
    token: randomUUID(),
    widgetToken: randomUUID(),
  };
  const server = createApp({ dataDir, credentials });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  let browser;
  t.after(async () => {
    await browser?.close();
    const ended = once(server, "close");
    server.close();
    server.closeAllConnections();
    await ended;
    await rm(dataDir, { recursive: true, force: true });
  });
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: "chrome" },
  );
  const page = await browser.newPage({
    timezoneId: "America/Los_Angeles",
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date("2037-12-07T05:30:00Z"));
  const auth = { Authorization: "Bearer " + credentials.token };
  async function create(kind, data) {
    const response = await page.request.post(base + "/api/v1/" + kind, {
      headers: auth,
      data,
    });
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  await page.request.patch(base + "/api/v1/settings", {
    headers: auth,
    data: { timezone: "Asia/Shanghai" },
  });
  const local = (day, hour) =>
    "2037-12-" + String(day).padStart(2, "0") + "T" + hour + ":00+08:00";
  const courses = [];
  for (const day of [7, 8, 9, 10, 13]) {
    const task = await create("tasks", {
      title: "示例课程A｜21:00–22:00（已确认）",
      startAt: local(day, "21:00"),
      tags: ["已确认课程", "示例类别"],
    });
    courses.push(
      await create("events", {
        title: "示例课程A",
        taskId: task.id,
        startAt: local(day, "21:00"),
        endAt: local(day, "22:00"),
      }),
    );
  }
  await create("events", {
    title: "上课",
    startAt: local(9, "15:00"),
    endAt: local(9, "17:00"),
  });
  for (const [day, at, title] of [
    [9, "17:00", "示例同学模拟可约｜17:00后（原16:00后）"],
    [10, "12:00", "示例同学模拟可约｜12:00–14:00"],
    [11, "19:00", "示例同学模拟可约｜19:00后"],
  ])
    await create("tasks", {
      title,
      startAt: local(day, at),
      tags: ["待确认约课", "可约时间"],
    });
  await create("tasks", {
    title: "今日早上已安排的任务",
    startAt: local(7, "08:00"),
  });
  await create("events", {
    title: "上午已结束的课程",
    startAt: local(7, "09:00"),
    endAt: local(7, "10:00"),
  });
  await create("tasks", {
    title: "已结束的可约事项",
    startAt: local(11, "10:00"),
    status: "completed",
    tags: ["待确认约课", "可约时间"],
  });
  await create("tasks", {
    title: "持续跟进的准备",
    status: "in_progress",
    startAt: local(5, "10:00"),
  });
  await create("tasks", { title: "无日期收集项" });
  await create("tasks", {
    title: "有始末日期的项目",
    startAt: local(8, "08:00"),
    dueAt: local(11, "18:00"),
  });
  await create("events", {
    title: "跨日校对",
    startAt: local(7, "23:00"),
    endAt: local(8, "01:00"),
  });
  await create("events", {
    title: "午夜结束",
    startAt: local(9, "23:00"),
    endAt: local(10, "00:00"),
  });
  for (let i = 0; i < 7; i++)
    await create("events", {
      title: "逐项课程 " + i,
      startAt: local(10, String(i + 8).padStart(2, "0") + ":00"),
      endAt: local(10, String(i + 8).padStart(2, "0") + ":30"),
    });

  await page.goto(base);
  await page.locator("[type=password]").fill(credentials.password);
  await page.locator("[type=password]").press("Enter");
  const board = page.getByRole("region", { name: "多日日程看板" });
  await board.waitFor();
  const day = (n) =>
    board.locator(
      '.agenda-day[data-day="2037-12-' + String(n).padStart(2, "0") + '"]',
    );
  assert.equal(await board.locator(".agenda-day").count(), 5);
  assert.equal(
    await board.locator(".confirmed").filter({ hasText: "示例课程A" }).count(),
    4,
  );
  assert.equal(
    await board
      .getByText("示例课程A｜21:00–22:00（已确认）", { exact: true })
      .count(),
    0,
  );
  await day(9)
    .getByRole("button", { name: "15:00–17:00 上课 已确认", exact: true })
    .waitFor();
  for (const n of [7, 8, 9, 10])
    await day(n)
      .getByRole("button", { name: "21:00–22:00 示例课程A 已确认", exact: true })
      .waitFor();
  const tentative = day(9).locator(".tentative");
  assert.match(await tentative.innerText(), /待确认/);
  assert.match(
    await tentative.innerText(),
    /示例同学模拟可约｜17:00后（原16:00后）/,
  );
  assert.match(
    await day(9).locator(".agenda-booked").innerText(),
    /3 项日程 · 4 小时/,
  );
  assert.equal(
    await day(10).locator(".confirmed").filter({ hasText: "逐项课程" }).count(),
    7,
  );
  assert.equal(await day(10).getByText("午夜结束", { exact: true }).count(), 0);
  await day(7)
    .getByRole("button", { name: /23:00–24:00 跨日校对/ })
    .waitFor();
  await day(8)
    .getByRole("button", { name: /00:00–01:00 跨日校对/ })
    .waitFor();
  assert.equal(
    await board.getByText("有始末日期的项目", { exact: true }).count(),
    2,
  );
  assert.equal(
    await day(9).getByText("有始末日期的项目", { exact: true }).count(),
    0,
  );
  assert.equal(
    await day(7).getByText("今日早上已安排的任务", { exact: true }).count(),
    1,
  );
  await day(7)
    .getByRole("button", {
      name: "09:00–10:00 上午已结束的课程 已结束",
      exact: true,
    })
    .waitFor();
  const completed = day(11)
    .locator(".agenda-card")
    .filter({ hasText: "已结束的可约事项" });
  assert.match(await completed.innerText(), /已完成/);
  assert.doesNotMatch(await completed.innerText(), /待确认|可约时间/);
  assert.equal(
    await completed.evaluate((node) => node.classList.contains("tentative")),
    false,
  );
  assert.equal(
    await board.getByText("持续跟进的准备", { exact: true }).count(),
    0,
  );
  await page
    .getByRole("region", { name: "今日待跟进" })
    .getByText("持续跟进的准备", { exact: true })
    .waitFor();
  assert.equal(
    await board.getByText("无日期收集项", { exact: true }).count(),
    0,
  );
  const columns = await board.locator(".agenda-day").evaluateAll((nodes) =>
    nodes.map((n) => {
      const b = n.getBoundingClientRect();
      return { x: b.x, y: b.y, right: b.right };
    }),
  );
  assert.ok(columns.every((c) => c.y === columns[0].y));
  assert.ok(columns.at(-1).right <= 1440);

  await board.getByRole("button", { name: "7 天", exact: true }).click();
  assert.equal(await board.locator(".agenda-day").count(), 7);
  await day(12).getByText("这一天还没有安排", { exact: true }).waitFor();
  await day(13)
    .getByRole("button", { name: "21:00–22:00 示例课程A 已确认", exact: true })
    .waitFor();
  await board.getByRole("button", { name: "后 7 天", exact: true }).click();
  assert.equal(
    await board.locator(".agenda-day").first().getAttribute("data-day"),
    "2037-12-14",
  );
  assert.equal(
    await page.getByRole("region", { name: "今日待跟进" }).count(),
    0,
  );
  await board.getByRole("button", { name: "前 7 天", exact: true }).click();
  await board.getByRole("button", { name: "5 天", exact: true }).click();
  await board.getByRole("button", { name: "后 5 天", exact: true }).click();
  assert.equal(
    await board.locator(".agenda-day").first().getAttribute("data-day"),
    "2037-12-12",
  );
  await board.getByRole("button", { name: "回今天", exact: true }).click();
  await day(9)
    .getByRole("button", { name: "15:00–17:00 上课 已确认", exact: true })
    .click();
  await page.getByRole("dialog").getByLabel("名称", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("dialog").getByLabel("开始时间").inputValue(),
    "2037-12-09T15:00",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await tentative.click();
  assert.equal(
    await page
      .getByRole("dialog")
      .getByLabel("名称", { exact: true })
      .inputValue(),
    "示例同学模拟可约｜17:00后（原16:00后）",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.screenshot({
    path: "/tmp/dayfold-overview-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const scrolling = board.locator(".agenda-scroll");
  assert.ok(
    await scrolling.evaluate((node) => node.scrollWidth > node.clientWidth),
  );
  await scrolling.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  assert.ok(await scrolling.evaluate((node) => node.scrollLeft > 0));
  await page.screenshot({
    path: "/tmp/dayfold-overview-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
});
