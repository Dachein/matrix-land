import { expect, test, type Locator } from "@playwright/test";
import { mockPortalApis } from "./fixtures/portalApi";
import { fallbackPortal } from "../../src/shared/fallbackPortal";
import { objectRef, type MapDetail, type MapPage } from "../../src/shared/dataMap";
import type { ImprovementDetail } from "../../src/portal/improvements/api";
import type { DeliveryView } from "../../src/shared/improvementDelivery";
import type { VerificationPanel, VerificationReceipt } from "../../src/shared/improvementVerification";
import type { ReleaseObservationView } from "../../src/shared/improvementRelease";
import { defaultTaskExecutionLimits } from "../../src/shared/taskExecution";

async function expectInsideViewport(locator: Locator) {
  await expect(locator).toBeVisible();
  await expect.poll(() => locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0
      && rect.right <= document.documentElement.clientWidth + 1
      && rect.bottom <= window.innerHeight + 1;
  })).toBe(true);
}

async function placeTriggerNearBottom(trigger: Locator) {
  await trigger.scrollIntoViewIfNeeded();
  await trigger.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().bottom - (window.innerHeight - 64));
  });
  await expect(trigger).toBeInViewport();
}

for (const locale of ["en", "zh-CN"]) {
  test(`Studio menus fit a short 320px viewport in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 300 });
    await page.addInitScript((value) => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    await page.goto("/studio");

    const create = page.getByRole("button", { name: locale === "en" ? "NEW APPS" : "新建 APPS", exact: true });
    await placeTriggerNearBottom(create);
    await create.click();
    const menu = page.getByRole("menu");
    await expectInsideViewport(menu);
    await menu.getByRole("menuitem").last().focus();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(create).toBeFocused();

    const status = page.getByRole("button", { name: locale === "en" ? "All statuses" : "全部状态", exact: true });
    await placeTriggerNearBottom(status);
    await status.focus();
    await page.keyboard.press("Enter");
    const options = page.getByRole("listbox");
    await expectInsideViewport(options);
    await expect(options.getByRole("option")).toHaveCount(5);
    await options.getByRole("option").last().scrollIntoViewIfNeeded();
    await expectInsideViewport(options.getByRole("option").last());
    await page.keyboard.press("Escape");
    await expect(options).toHaveCount(0);
    await expect(status).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
}

for (const [locale, width] of [["en", 320], ["zh-CN", 768], ["en", 1440]] as const) {
  test(`Studio contains long App names and links at ${width}px in ${locale}`, async ({ page }) => {
    const shortWindow = width === 320;
    const name = "W".repeat(100);
    const description = "https://workspace.example.invalid/" + "x".repeat(120);
    await page.setViewportSize({ width, height: shortWindow ? 300 : 720 });
    await page.addInitScript(value => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    await page.route("**/api/apps/inventory", route => route.fulfill({
      json: {
        apps: [{
          id: "layout-inventory-app", appCode: "layout-inventory", name, description,
          type: "web", status: "provisioning", visibility: "private",
          ownerUserId: fallbackPortal.currentUser.id, accessTargets: [], resources: [],
          deployments: [], secrets: [], domains: [], updatedAt: "2026-11-30T00:00:00.000Z",
          manifest: { email: { sending: { enabled: false }, routing: { enabled: false } } }
        }],
        skills: []
      }
    }));
    await page.route("**/api/apps/apps/layout-inventory-app/source-snapshots", route => route.fulfill({
      json: { sourceSnapshots: [] }
    }));
    await page.goto("/studio");
    if (width === 1440) {
      await page.getByRole("button", { name: "Open Live", exact: true }).click();
      await expect(page.getByRole("complementary", { name: "Live platform rail" })).toBeVisible();
    }

    const row = page.getByRole("button", { name: new RegExp(name) });
    await expect(row).toBeVisible();
    await expect(row.getByText(name, { exact: true })).toBeVisible();
    await expect(row.getByText(description, { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(row.locator(".appsProductMain"));
    await expectNoHorizontalOverflow(row);

    await row.getByText(name, { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(name) });
    await expectInsideViewport(dialog);
    await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(dialog);
    const appName = dialog.locator(".appsBasicInfoGrid").getByText(name, { exact: true });
    const scrollPane = dialog.locator(".appsDetailTabScroll");
    await expect.poll(() => scrollPane.evaluate(element => element.clientHeight)).toBeGreaterThanOrEqual(64);
    await appName.evaluate(element => element.scrollIntoView({ block: "center" }));
    await expect(appName).toBeInViewport({ ratio: 0.9 });
    const edit = dialog.getByRole("button", { name: locale === "en" ? "Edit" : "编辑", exact: true });
    await edit.scrollIntoViewIfNeeded();
    await expectInsideViewport(edit);
    await edit.click();
    await expect(dialog.getByLabel(locale === "en" ? "App name" : "应用名称", { exact: true })).toHaveValue(name);

    if (shortWindow) {
      await dialog.getByRole("tab", { name: "Deployment history", exact: true }).click();
      const history = dialog.getByRole("heading", { name: "Release and deployment history" });
      await history.scrollIntoViewIfNeeded();
      await expect(history).toBeInViewport();
      await expectNoHorizontalOverflow(dialog);
    }
  });
}

test("mobile navigation remains scrollable and closes cleanly on Escape and resize", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  await page.addInitScript(() => localStorage.setItem("workspace-ai:locale", "en"));
  await mockPortalApis(page);
  await page.goto("/studio");

  const trigger = page.locator(".portal-mobile-header button[aria-controls='portal-primary-navigation']");
  const rail = page.locator("#portal-primary-navigation");
  await expect(rail).toHaveAttribute("inert", "");
  await trigger.click();
  await expect(rail).not.toHaveAttribute("inert", "");
  const language = rail.getByRole("combobox");
  await language.focus();
  await expect(language).toBeFocused();
  await expectInsideViewport(language);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(rail).toHaveAttribute("inert", "");

  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(trigger).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(rail).not.toHaveAttribute("inert", "");
  await page.setViewportSize({ width: 390, height: 300 });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toHaveAttribute("inert", "");
});

for (const [locale, width] of [["en", 320], ["zh-CN", 900]] as const) {
  test(`backup tabs and node form fit in ${locale} at ${width}px`, async ({ page }) => {
    const english = locale === "en";
    await page.setViewportSize({ width, height: 300 });
    await page.addInitScript(value => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    const detail = "https://diagnostics.example.invalid/" + "x".repeat(160);
    await page.route("**/api/admin/installation", route => route.fulfill({ json: {
      release: "0".repeat(64), modules: ["operations"], entraConfigured: false,
      receipts: [{ kind: "model-call", status: "failed", startedAt: 1795996800000, detail }]
    } }));
    await page.route("**/auth/setup/ownership", route => route.fulfill({ json: { isOwner: true } }));
    for (const key of ["apps", "jobs", "nodes"]) {
      await page.route(`**/api/backups/admin/${key}`, route => route.fulfill({ json: { [key]: [] } }));
    }
    await page.goto("/admin/operations");

    const receipt = page.getByText(detail, { exact: true });
    await expect(receipt).toBeVisible();
    await expectNoHorizontalOverflow(receipt.locator(".."));
    await page.getByRole("button", { name: english ? "Prepare transfer" : "准备移交", exact: true }).click();
    const transfer = page.locator(".workspace-ownership-transfer");
    const recipient = transfer.getByRole("textbox");
    await recipient.scrollIntoViewIfNeeded();
    await recipient.focus();
    await expectInsideViewport(recipient);
    await expectNoHorizontalOverflow(transfer);
    const focusStyle = await recipient.evaluate(element => {
      const style = getComputedStyle(element);
      return { outline: style.outlineStyle, border: style.borderBottomColor !== style.borderTopColor };
    });
    expect(focusStyle).toEqual({ outline: "none", border: true });
    await transfer.getByRole("button", { name: english ? "Cancel" : "取消", exact: true }).click();

    const tabs = page.getByRole("tablist");
    const tasks = tabs.getByRole("tab", { name: english ? "Tasks" : "任务管理", exact: true });
    await tasks.click();
    await expect(tasks).toHaveAttribute("aria-selected", "true");
    await expectNoHorizontalOverflow(tabs);
    const add = page.getByRole("button", { name: english ? "Add backup node" : "新增备份节点", exact: true });
    await add.press("Enter");
    const dialog = page.getByRole("dialog");
    await expectInsideViewport(dialog);
    await expectNoHorizontalOverflow(dialog);
    await page.mouse.click(4, 4);
    await expect(dialog).toBeVisible();
    const create = dialog.getByRole("button", { name: english ? "Create node" : "创建节点", exact: true });
    await create.scrollIntoViewIfNeeded();
    await expectInsideViewport(create);
    await expect(create).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();
  });
}

test("keyboard opens knowledge actions next to the trigger in a short mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 300 });
  await page.addInitScript(() => localStorage.setItem("workspace-ai:locale", "en"));
  await mockPortalApis(page);
  await page.goto("/knowledge");

  const trigger = page.locator('[data-knowledge-item-id="shared-collaborator-folder"]').getByRole("button", { name: "File action menu" });
  await placeTriggerNearBottom(trigger);
  await trigger.press("Enter");
  const menu = page.getByRole("menu", { name: "File action menu" });
  await expectInsideViewport(menu);
  await expect.poll(async () => {
    const [menuRect, triggerRect] = await Promise.all([menu.boundingBox(), trigger.boundingBox()]);
    return !!(menuRect && triggerRect
      && Math.abs(menuRect.x + menuRect.width - triggerRect.x - triggerRect.width) <= 12);
  }).toBe(true);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expectInsideViewport(menu);
  await page.evaluate(() => window.scrollBy(0, -70));
  await expect(menu).toHaveCount(0);
});

for (const [locale, width] of [["en", 320], ["zh-CN", 1261]] as const) {
  const longId = "a".repeat(180);
  const longTitle = "W".repeat(100);
  const observedAt = "2026-11-30T00:00:00.000Z";

  test(`data map details fit the workspace in ${locale} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.addInitScript(value => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    const object = {
      ref: objectRef({ kind: "app", id: longId }), kind: "app", title: longTitle,
      status: "published", source: "apps", observedAt
    } as const;
    const neighbor = {
      ...object, ref: objectRef({ kind: "app_version", id: longId, parentId: longId }),
      kind: "app_version", title: locale === "en" ? "Published release " + longTitle : "已发布版本" + longTitle
    } as const;
    const earlier = {
      ...neighbor, ref: objectRef({ kind: "app_version", id: "earlier", parentId: longId }),
      title: locale === "en" ? "Earlier release" : "历史版本"
    };
    await page.route(/\/api\/data-map\?/, route => route.fulfill({
      json: { schemaVersion: 1, objects: [object], nextCursor: null } satisfies MapPage
    }));
    await page.route(/\/api\/data-map\/object\?/, route => {
      const selected = new URL(route.request().url()).searchParams.get("ref");
      const json: MapDetail = selected === neighbor.ref
        ? { schemaVersion: 1, object: neighbor, edges: [], neighbors: [], incomplete: false }
        : {
          schemaVersion: 1, object, neighbors: [neighbor, earlier], incomplete: false,
          edges: [neighbor, earlier].map(item => ({ from: item.ref, to: object.ref, kind: "version_of" }))
        };
      return route.fulfill({ json });
    });

    await page.goto("/data-map");
    const app = page.locator(".data-map-layout aside").getByRole("button", { name: new RegExp(longTitle) });
    await app.click();
    await expect(page.getByRole("heading", { name: longTitle, exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page.locator(".data-map-detail"));

    const graph = page.locator(".data-map-graph");
    const related = graph.getByRole("button", { name: new RegExp(neighbor.title) });
    await expect(graph.getByRole("button")).toHaveCount(2);
    const sharesRow = await graph.getByRole("button").evaluateAll(([first, second]) => first.getBoundingClientRect().top === second.getBoundingClientRect().top);
    expect(sharesRow).toBe(width > 320);
    await related.scrollIntoViewIfNeeded();
    await expectInsideViewport(related);
    const size = await related.boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
    await related.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: neighbor.title, exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page.locator(".data-map-detail"));

    await app.click();
    await page.getByRole("button", { name: locale === "en" ? "Browse all versions" : "浏览全部版本", exact: true }).click();
    await expect(page.locator(".data-map-layout aside code")).toHaveText(object.ref);
    await expectNoHorizontalOverflow(page.locator(".data-map-layout aside"));
  });

  test(`feedback details fit the workspace in ${locale} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.addInitScript(value => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    const signal = {
      id: "00000000-0000-4000-8000-000000000001", title: longTitle, description: longTitle,
      subjectType: "app", subjectId: longId, status: "received", createdAt: observedAt,
      mergedInto: null, intakeKind: "portal", intakeContext: "{}"
    } as const;
    await page.route(/\/api\/improvements(?:\?.*)?$/, route => route.fulfill({ json: { signals: [signal], nextCursor: null } }));
    await page.route(`**/api/improvements/${signal.id}`, route => route.fulfill({
      json: { signal, events: [], task: null, merge: null, sources: [], mergedReports: [] } satisfies ImprovementDetail
    }));

    await page.goto("/improvements");
    await page.getByRole("button", { name: new RegExp(longTitle) }).click();
    await expect(page.getByRole("heading", { name: longTitle, exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page.locator(".improvements-content"));
  });
}

for (const [locale,width,fromRun] of [['en',1360,true],['zh-CN',320,false]] as const) {
  test(`delivery requires explicit checks with a ${fromRun?'linked execution':'manual report'} at ${width}px`, async ({page}) => {
    const en=locale==='en',id=crypto.randomUUID(),executionId=crypto.randomUUID(),deliveryId=crypto.randomUUID();
    const createdAt='2026-12-01T00:00:00.000Z',limits=defaultTaskExecutionLimits;
    const run={mateId:'mate-one',taskId:'task-one',runId:'run-one'};
    const criteria='The ownership inbox opens twice without an error.';
    const checks=fromRun?[criteria]:[criteria,'刷新后继续显示空收件箱。'];
    const signal={id,title:'Ownership inbox',description:'Verify inbox loading',subjectType:'workspace',subjectId:'current',
      status:'proposed',createdAt,mergedInto:null,intakeKind:'portal',intakeContext:'{}'} as const;
    const attempt={id:executionId,attempt:1,mateId:run.mateId,releaseId:'release-one',createdAt,limits,runtimeTaskId:run.taskId,settled:true,admissionClosed:false};
    const empty={revision:0,state:'draft',currentDeliveryId:null,readOnly:false,delivery:null,events:[],nextBefore:null} satisfies DeliveryView;
    let delivery:DeliveryView=empty;
    await page.setViewportSize({width,height:720});
    await page.addInitScript(value=>localStorage.setItem('workspace-ai:locale',value),locale);
    await mockPortalApis(page,{modules:fromRun?['studio','mate','connections']:['studio','connections']});
    await page.route(/\/api\/improvements(?:\?.*)?$/,route=>route.fulfill({json:{signals:[signal],nextCursor:null}}));
    const task={id:crypto.randomUUID(),objective:'Restore the inbox',acceptanceCriteria:checks.join('\n'),status:'draft'} as const;
    await page.route(`**/api/improvements/${id}`,route=>route.fulfill({json:{signal,task,events:[],sources:[],merge:null,mergedReports:[]} satisfies ImprovementDetail}));
    await page.route(/\/api\/improvements\/[^/]+\/executions\?/,route=>route.fulfill({json:{
      latestAttempt:fromRun?1:0,readOnly:false,executions:fromRun?[attempt]:[],nextBefore:null,selected:fromRun?attempt:null,runtimeAvailable:fromRun,
      task:fromRun?{id:run.taskId,mateId:run.mateId,activeRunId:run.runId,releaseId:attempt.releaseId,status:'completed',
        execution:{usage:{modelRequests:1,toolCalls:0},limits},conclusion:{summary:'Agent supplied a draft summary.',failures:[],pendingApprovals:[]}}:null
    }}));
    await page.route(/\/api\/improvements\/[^/]+\/verifications\?/,route=>route.fulfill({json:{enabled:false,readOnly:false,currentSuite:null,suites:[],candidates:[],requests:[],suiteBefore:null,candidateBefore:null,before:null} satisfies VerificationPanel}));
    await page.route(/\/api\/improvements\/[^/]+\/deliveries(?:\?.*)?$/,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:delivery});
      const {report}=route.request().postDataJSON();
      expect(report.executionId).toBe(fromRun?executionId:undefined);
      expect(report.run).toEqual(fromRun?run:undefined);
      expect(report.checks).toEqual(checks.map(criterion=>({criterion,outcome:'passed',evidence:'Two consecutive page loads succeeded.'})));
      delivery={...empty,revision:1,state:'submitted',currentDeliveryId:deliveryId,delivery:{id:deliveryId,report,createdAt,actorKind:'portal',
        run:fromRun?{id:run.runId,taskId:run.taskId,releaseId:attempt.releaseId,status:'completed'}:null,runAvailable:true}};
      return route.fulfill({status:201,json:{eventId:deliveryId,revision:1,replayed:false}});
    });
    await page.route(`**/api/improvements/${id}/deliveries/review`,route=>{
      expect(route.request().postDataJSON()).toMatchObject({decision:'accepted',confirmed:true,deliveryId,baseRevision:1});
      delivery={...delivery,state:'accepted',revision:2};
      return route.fulfill({status:201,json:{revision:2}});
    });
    await page.goto('/improvements/'+id);
    const panel=page.getByRole('region',{name:en?'Delivery and review':'交付与验收'});
    if(fromRun){
      await page.getByRole('button',{name:'Use this run in a delivery report'}).click();
      await panel.getByRole('button',{name:'Draft from selected execution'}).click();
      await expect(panel.getByRole('textbox',{name:'Run ID',exact:true})).toHaveAttribute('readonly','');
      await expect(panel.getByLabel('Change summary')).toHaveValue('Agent supplied a draft summary.');
    }else{
      await panel.getByRole('button',{name:'提交交付报告',exact:true}).click();
      await panel.getByLabel('修改说明').fill('Manually checked the repaired inbox.');
    }
    const criterionInputs=panel.getByRole('textbox',{name:en?'Acceptance check':'验收项',exact:true});
    await expect(criterionInputs).toHaveCount(checks.length);
    for(const [index,criterion] of checks.entries()){
      await expect(criterionInputs.nth(index)).toHaveValue(criterion);
      const outcome=panel.getByRole('combobox',{name:en?'Reported outcome':'报告结果',exact:true}).nth(index);
      await expect(outcome).toHaveValue('not_run');
      await outcome.selectOption('passed');
      await panel.getByRole('textbox',{name:en?'Method and evidence':'检查方法与证据',exact:true}).nth(index).fill('Two consecutive page loads succeeded.');
    }
    await expectNoHorizontalOverflow(panel);
    await panel.getByRole('button',{name:en?'Submit report':'提交报告',exact:true}).click();
    const accept=panel.getByRole('button',{name:en?'Accept delivery':'接受交付',exact:true});
    await expect(accept).toBeDisabled();
    await panel.getByLabel(en?'Review notes or reason for reopening':'验收说明或重新打开原因').fill('Checked the inbox against the proposal.');
    await panel.getByRole('checkbox',{name:en?/I have checked this delivery/:/我已对照任务验收标准/}).check();
    await accept.click();
    await expect(panel.getByText(en?'Accepted':'已接受',{exact:true})).toBeVisible();
  });
}

async function expectNoHorizontalOverflow(locator: Locator) {
  await expect.poll(() => locator.evaluate(element => ({
    panel: element.scrollWidth - element.clientWidth,
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }))).toEqual({ panel: 0, page: 0 });
}

test('a mobile map link opens the selected observation below the fixed header', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.addInitScript(() => localStorage.setItem('workspace-ai:locale','en'));
  await mockPortalApis(page);
  const observedAt = '2026-11-30T00:00:00.000Z';
  const ref = objectRef({kind:'release_observation',id:'observation-one'});
  const applications = Array.from({length:25},(_,index)=>({
    ref:objectRef({kind:'app',id:`app-${index}`}), kind:'app' as const, title:`Application ${index}`,
    status:'published', source:'apps' as const, observedAt
  }));
  await page.route(/\/api\/data-map\?/,route=>route.fulfill({json:{schemaVersion:1,objects:applications,nextCursor:null} satisfies MapPage}));
  await page.route(/\/api\/data-map\/object\?/,route=>route.fulfill({json:{
    schemaVersion:1,object:{ref,kind:'release_observation',title:'Version 1.2',status:'improved',source:'core',observedAt},
    neighbors:[],edges:[],incomplete:false
  } satisfies MapDetail}));
  await page.goto('/data-map?'+new URLSearchParams({ref}));
  const selection = page.getByRole('heading',{name:'Version 1.2',exact:true});
  await expect(selection).toBeFocused();
  await expectInsideViewport(selection);
  expect(await selection.evaluate(element=>element.getBoundingClientRect().top>=document.querySelector('.portal-mobile-header')!.getBoundingClientRect().bottom)).toBe(true);
});

for (const [locale,width] of [['en',1360],['zh-CN',320]] as const) {
  test(`opens the exact delivery and verification from a release in ${locale} at ${width}px`, async ({page}) => {
    const english=locale==='en';
    const id=(suffix:string)=>`00000000-0000-4000-8000-00000000000${suffix}`;
    const signalId=id('1'), observationId=id('2'), acceptanceId=id('3'), deliveryId=id('4'), requestId=id('5');
    const observedAt='2026-11-30T00:00:00.000Z';
    const signal={id:signalId,title:'Studio inbox',description:'Inbox status is missing.',subjectType:'workspace',subjectId:'current',status:'proposed',createdAt:observedAt,mergedInto:null,intakeKind:'portal',intakeContext:'{}'} as const;
    const task={id:id('6'),objective:'Restore the inbox',acceptanceCriteria:'The inbox loads',status:'draft'} as const;
    const deliveryTitle='Inbox delivery before reopening';
    const release={ref:objectRef({kind:'release_observation',id:observationId}),kind:'release_observation',title:'Portal 1.0.0',status:'improved',source:'core',observedAt} as const;
    const acceptance={...release,ref:objectRef({kind:'improvement_acceptance',id:acceptanceId}),kind:'improvement_acceptance',title:'#4',status:'accepted'} as const;
    const delivery={...release,ref:objectRef({kind:'improvement_delivery',id:deliveryId}),kind:'improvement_delivery',title:'#3',status:'submitted'} as const;
    const verification={...release,ref:objectRef({kind:'improvement_verification',id:requestId}),kind:'improvement_verification',title:'v1 · 00000000',status:'passed'} as const;
    const candidateSha256='b'.repeat(64), suiteId=id('7');
    const edge=(from:string,to:string,kind:MapDetail['edges'][number]['kind'])=>({from,to,kind});
    const details: Record<string,MapDetail>={
      [release.ref]:{schemaVersion:1,object:release,neighbors:[acceptance],edges:[edge(release.ref,acceptance.ref,'uses_acceptance')],incomplete:false},
      [acceptance.ref]:{schemaVersion:1,object:acceptance,neighbors:[delivery,verification],edges:[edge(acceptance.ref,delivery.ref,'accepts_delivery'),edge(acceptance.ref,verification.ref,'checks_candidate')],incomplete:false,improvementEvidence:{signalId,deliveryId}},
      [delivery.ref]:{schemaVersion:1,object:delivery,neighbors:[verification],edges:[edge(delivery.ref,verification.ref,'checks_candidate')],incomplete:false,improvementEvidence:{signalId,deliveryId}},
      [verification.ref]:{schemaVersion:1,object:verification,neighbors:[],edges:[],incomplete:false,improvementEvidence:{signalId,suiteId,suiteRevision:1,candidateSha256}}
    };
    await page.setViewportSize({width,height:720});
    await page.addInitScript(value=>localStorage.setItem('workspace-ai:locale',value),locale);
    await mockPortalApis(page);
    await page.route(/\/api\/data-map\?/,route=>route.fulfill({json:{schemaVersion:1,objects:[],nextCursor:null} satisfies MapPage}));
    await page.route(/\/api\/data-map\/object\?/,route=>route.fulfill({json:details[new URL(route.request().url()).searchParams.get('ref')!]}));
    await page.route(/\/api\/improvements(?:\?.*)?$/,route=>route.fulfill({json:{signals:[signal],nextCursor:null}}));
    await page.route(`**/api/improvements/${signalId}`,route=>route.fulfill({json:{signal,task,sources:[],merge:null,mergedReports:[],events:[]} satisfies ImprovementDetail}));
    await page.route(/\/api\/improvements\/[^/]+\/deliveries(?:\?.*)?$/,route=>{
      const selected=new URL(route.request().url()).searchParams.get('delivery')===deliveryId;
      return route.fulfill({json:{revision:5,state:'reopened',currentDeliveryId:id('9'),readOnly:false,
        delivery:selected?{id:deliveryId,report:{summary:deliveryTitle,checks:[{criterion:'Inbox renders',outcome:'passed',evidence:'Verified by reviewer'}],artifacts:[]},createdAt:observedAt,actorKind:'portal',run:null,runAvailable:true}:null,
        events:[],nextBefore:null} satisfies DeliveryView});
    });
    await page.route(/\/api\/improvements\/[^/]+\/verifications(?:\?.*)?$/,route=>route.fulfill({json:{enabled:false,readOnly:false,currentSuite:null,suites:[],candidates:[],requests:[],suiteBefore:null,candidateBefore:null,before:null} satisfies VerificationPanel}));
    await page.route(`**/api/improvements/${signalId}/verifications/requests/${requestId}`,route=>route.fulfill({json:{requestId,state:'passed',finishedAt:observedAt,expiresAt:observedAt,
      candidate:{id:id('8'),sha256:candidateSha256},suite:{id:suiteId,revision:1,sha256:'a'.repeat(64)},
      result:{runnerVersion:'worker-json/v1',outcome:'passed',checks:[{caseId:'inbox',criterion:'Inbox renders',passed:true,reason:'matched',actualStatus:200,actualJson:{ok:true}}]}} satisfies VerificationReceipt}));

    await page.goto('/data-map?'+new URLSearchParams({ref:release.ref}));
    const graph=page.locator('.data-map-graph');
    await graph.getByRole('button',{name:english?/Human acceptance #4/:/人工验收 #4/}).click();
    await page.getByRole('link',{name:english?'Open delivery report':'打开交付报告'}).click();
    const report=page.locator('.improvement-delivery-report');
    await expect(report.getByRole('heading',{name:deliveryTitle})).toBeInViewport();
    await expect(report).toBeFocused();
    await expectNoHorizontalOverflow(report);
    await report.getByRole('link',{name:english?'View evidence in data map':'在数据地图中查看证据'}).click();
    await graph.getByRole('button',{name:english?/Candidate verification v1/:/候选验证结果 v1/}).click();
    await page.getByRole('link',{name:english?'Open verification result':'打开验证结果'}).click();
    const receipt=page.locator('.improvement-verification-result');
    await expect(receipt.getByRole('heading')).toBeInViewport();
    await expect(receipt).toBeFocused();
    await expect(receipt).toContainText(candidateSha256);
    await expectNoHorizontalOverflow(receipt);
    if(width===320)expect(await receipt.evaluate(element=>element.getBoundingClientRect().top>=document.querySelector('.portal-mobile-header')!.getBoundingClientRect().bottom)).toBe(true);
  });
}

for (const [locale,width] of [['en',1360],['zh-CN',320]] as const) {
  test(`reports a recurrence and drafts the next improvement in ${locale} at ${width}px`, async ({page}) => {
    const en=locale==='en';
    const id=(n:number)=>'00000000-0000-4000-8000-00000000000'+n;
    const [originalId,observationId,acceptanceId,deliveryId,recurrenceId]=[1,2,3,4,5].map(id);
    const observedAt='2026-11-30T00:00:00.000Z';
    const signal={id:originalId,title:'Studio inbox',description:'The inbox previously failed.',subjectType:'workspace',subjectId:'current',status:'proposed',createdAt:observedAt,mergedInto:null,intakeKind:'portal',intakeContext:'{}'} as const;
    const originalTask={id:id(6),objective:'Restore the inbox',acceptanceCriteria:'The inbox loads',status:'draft'} as const;
    const next={...signal,id:recurrenceId,title:'Inbox error returned',description:'The list failed again after reload.',intakeContext:JSON.stringify({eventKind:'release.recurrence.reported',observationId})};
    const originalReport={signal,task:originalTask,sources:[],merge:null,mergedReports:[],events:[]} satisfies ImprovementDetail;
    let nextTask:ImprovementDetail['task']=null;
    const writes:string[]=[];
    await page.setViewportSize({width,height:720});
    await page.addInitScript(value=>localStorage.setItem('workspace-ai:locale',value),locale);
    await mockPortalApis(page);
    await page.route(/\/api\/improvements(?:\?.*)?$/,route=>route.fulfill({json:{signals:[signal],nextCursor:null}}));
    await page.route(`**/api/improvements/${originalId}`,route=>route.fulfill({json:originalReport}));
    await page.route(`**/api/improvements/${recurrenceId}`,route=>route.fulfill({json:{...originalReport,
      signal:{...next,status:nextTask?'proposed':'received'},task:nextTask}}));
    await page.route(`**/api/improvements/${recurrenceId}/proposal`,route=>{
      const {objective,acceptanceCriteria}=route.request().postDataJSON();
      nextTask={id:id(7),objective,acceptanceCriteria,status:'draft'};
      return route.fulfill({json:{task:nextTask,replayed:false}});
    });
    await page.route(/\/api\/improvements\/[^/]+\/deliveries(?:\?.*)?$/,route=>route.fulfill({json:{
      revision:2,state:'accepted',currentDeliveryId:deliveryId,readOnly:false,delivery:null,events:[],nextBefore:null
    } satisfies DeliveryView}));
    await page.route(`**/api/improvements/${originalId}/release-observations`,route=>route.fulfill({json:{
      acceptanceId,observations:[{id:observationId,revision:1,acceptanceId,deliveryId,acceptanceRevision:2,outcome:'improved',
        evidence:'The inbox loaded after release.',recordedAt:observedAt,release:{kind:'portal',deploymentId:id(8),version:'1.0.0',
          sourceSha256:'a'.repeat(64),artifactSha256:'b'.repeat(64),deployedAt:observedAt,status:'published'}}],
      latestReleaseStatus:'published',followUps:{related:[],sameApp:[],through:null,moreRelated:false,moreSameApp:false},nextBefore:null
    } satisfies ReleaseObservationView}));
    await page.route(`**/api/improvements/${originalId}/release-observations/${observationId}/follow-ups`,route=>{
      writes.push(route.request().headers()['idempotency-key']!);
      expect(route.request().postDataJSON()).toEqual({title:next.title,description:next.description});
      return writes.length===1 ? route.fulfill({status:503,json:{error:'fixture_unavailable'}})
        : route.fulfill({status:201,json:{id:recurrenceId,replayed:false}});
    });

    await page.goto('/improvements/'+originalId);
    await page.getByText(en?'Report that the issue returned':'报告问题复发',{exact:true}).click();
    const section=page.getByRole('region',{name:en?'Release observations':'发布效果观察',exact:true});
    await section.getByLabel(en?'Report title':'反馈标题').fill(next.title);
    const notes=section.getByLabel(en?'What did you observe this time?':'这次观察到了什么？');
    await notes.fill(next.description);
    const submit=section.getByRole('button',{name:en?'Save recurrence report':'保存复发反馈'});
    await submit.click();
    await expect(section.getByRole('alert')).toBeVisible();
    await expect(notes).toHaveValue(next.description);
    await submit.click();
    await section.getByRole('link',{name:en?'Open the new report':'打开新反馈'}).click();
    expect(writes).toEqual([writes[0],writes[0]]);
    expect(writes[0]).toBeTruthy();
    await expect(page.getByRole('heading',{name:next.title,exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:en?'View the original release observation':'查看原发布观察'})).toHaveAttribute('href',
      '/data-map?'+new URLSearchParams({ref:objectRef({kind:'release_observation',id:observationId})}));
    await page.getByLabel(en?'Objective':'目标',{exact:false}).fill('Prevent the repeated inbox error');
    await page.getByLabel(en?'Acceptance criteria':'验收标准',{exact:false}).fill('The inbox loads twice after a refresh');
    await page.getByRole('button',{name:en?'Create task draft':'创建任务草稿',exact:true}).click();
    await expect(page.getByText('Prevent the repeated inbox error',{exact:true})).toBeVisible();
    await expectNoHorizontalOverflow(page.locator('.improvements-content'));
  });
}

test('knowledge folders expose paged children and file source links in the mobile map', async ({ page }) => {
  await page.setViewportSize({width:390,height:720});
  await page.addInitScript(()=>localStorage.setItem('workspace-ai:locale','zh-CN'));
  await mockPortalApis(page);
  const folder = {ref:objectRef({kind:'knowledge_object',id:'folder-1'}), title:'研究资料', status:'folder',
    kind:'knowledge_object', source:'knowledge', observedAt:'2026-11-30T00:00:00.000Z'} as const;
  const file = {...folder, ref:objectRef({kind:'knowledge_object',id:'file-1'}), title:'市场报告.md',status:'file'} as const;
  const edge = {kind:'contains',from:folder.ref,to:file.ref} as const;
  await page.route(/\/api\/data-map\?/,route=>{
    const url=new URL(route.request().url());
    const objects=url.searchParams.has('parent')?[file]:url.searchParams.get('kind')==='knowledge_object'?[folder]:[];
    return route.fulfill({json:{schemaVersion:1, objects, nextCursor:null} satisfies MapPage});
  });
  await page.route(/\/api\/data-map\/object\?/,route=>{
    const folderSelected=new URL(route.request().url()).searchParams.get('ref')===folder.ref;
    return route.fulfill({json:{schemaVersion:1,object:folderSelected?folder:file,neighbors:folderSelected?[file]:[folder],edges:[edge],incomplete:false} satisfies MapDetail});
  });
  await page.goto('/data-map?'+new URLSearchParams({ref:folder.ref}));
  const detail=page.locator('.data-map-detail');
  await expectInsideViewport(detail.getByRole('heading',{name:folder.title,exact:true}));
  await detail.getByRole('button',{name:'浏览文件夹'}).click();
  const child=page.locator('.data-map-layout aside').getByRole('button',{name:/市场报告\.md/});
  await expectInsideViewport(child);
  await child.click();
  await expect(detail.getByRole('link',{name:'在知识库中打开文件'})).toHaveAttribute('href','/k/view/file-1');
  await expect(detail.getByRole('button',{name:/研究资料/}).first()).toBeVisible();
  await expectNoHorizontalOverflow(detail);
});
