import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adviseLandingPageInclude, validateRecords } from '../dist/validation.js';

function check(model, overrides = {}) {
  return validateRecords(model, {
    root: process.cwd(),
    phase: 'proposal',
    viewWarning: 12,
    ...overrides,
  });
}

function codes(report) {
  return report.findings.map(item => `${item.severity}:${item.code}@${item.location}`);
}

test('kind-aware missing_technology, behavioral exemptions, and accurate implementation_detail regex (#10)', () => {
  const model = {
    projectId: 'library',
    specification: {
      elements: {
        workload: { notation: 'Workload' },
        customBox: { notation: 'Custom runtime', tags: ['container'] },
        stage: { notation: 'Stage' },
        outcome: { notation: 'Outcome', tags: ['behavior'] },
        external: { notation: 'External system' },
      },
    },
    elements: {
      worker: { id: 'worker', kind: 'workload', title: 'Reservation worker', description: { txt: 'Processes holds.' } },
      workerWithTech: {
        id: 'workerWithTech', kind: 'workload', title: 'Template repository',
        technology: 'Python', description: { txt: 'Stores published templates.' },
      },
      custom: { id: 'custom', kind: 'customBox', title: 'Custom daemon', description: { txt: 'Runs background tasks.' } },
      queued: { id: 'queued', kind: 'stage', title: 'Queued', description: { txt: 'Waiting for copy.' } },
      expired: { id: 'expired', kind: 'outcome', title: 'Expired', description: { txt: 'Hold timed out.' } },
      repo: { id: 'repo', kind: 'external', title: 'Git repository', description: { txt: 'Hosts source code.' } },
      codeClass: {
        id: 'codeClass', kind: 'component', title: 'ReservationRepository',
        technology: 'Python', description: { txt: 'Data access helper.' },
      },
    },
    relations: {},
    views: {},
  };

  const report = check(model);
  assert.equal(report.valid, true);
  const found = codes(report);
  assert.ok(found.includes('warning:missing_technology@model.elements.worker'));
  assert.ok(found.includes('warning:missing_technology@model.elements.custom'));
  assert.ok(!found.includes('warning:missing_technology@model.elements.workerWithTech'));
  assert.ok(!found.includes('warning:missing_technology@model.elements.queued'));
  assert.ok(!found.includes('warning:missing_technology@model.elements.expired'));
  assert.ok(!found.includes('warning:missing_technology@model.elements.repo'));

  // Prose ending in "repository" must not trigger implementation_detail; PascalCase identifier must.
  assert.ok(!found.includes('warning:implementation_detail@model.elements.workerWithTech'));
  assert.ok(!found.includes('warning:implementation_detail@model.elements.repo'));
  assert.ok(found.includes('warning:implementation_detail@model.elements.codeClass'));
});

test('deployment relationships warn when unlabeled and error when dangling (#10)', () => {
  const model = {
    projectId: 'library',
    elements: {
      api: { id: 'api', kind: 'app', title: 'API', technology: 'Python', description: { txt: 'Serves requests.' } },
      db: { id: 'db', kind: 'store', title: 'DB', technology: 'Postgres', description: { txt: 'Stores data.' } },
    },
    relations: {},
    deployments: {
      elements: {
        'prod.api': { id: 'prod.api', element: 'api' },
        'prod.db': { id: 'prod.db', element: 'db' },
      },
      relations: {
        unlabeled: { source: { deployment: 'prod.api' }, target: { deployment: 'prod.db' } },
        labeled: { source: { deployment: 'prod.api' }, target: { deployment: 'prod.db' }, title: 'Queries' },
        dangling: { source: { deployment: 'prod.api' }, target: { deployment: 'prod.missing' }, title: 'Broken' },
      },
    },
    views: {},
  };

  const report = check(model);
  assert.equal(report.valid, false);
  const found = codes(report);
  assert.ok(found.includes('warning:unlabeled_deployment_relationship@model.deployments.relations.unlabeled'));
  assert.ok(!found.includes('warning:unlabeled_deployment_relationship@model.deployments.relations.labeled'));
  assert.ok(found.includes('error:dangling_deployment_relation@model.deployments.relations.dangling'));
});

test('specification checks flag missing notation on element, deployment, and styled relationship kinds (#9)', () => {
  const model = {
    projectId: 'library',
    specification: {
      elements: { app: {}, system: { notation: 'Software system' } },
      deployments: { host: {}, cluster: { notation: 'Cluster' } },
      relationships: {
        async: { line: 'dashed', color: 'amber' },
        sync: { line: 'solid', notation: 'Synchronous call' },
        plain: {},
      },
    },
    elements: {},
    relations: {},
    views: {},
  };

  const found = codes(check(model));
  assert.ok(found.includes('warning:missing_notation@specification.elements.app'));
  assert.ok(!found.includes('warning:missing_notation@specification.elements.system'));
  assert.ok(found.includes('warning:missing_notation@specification.deployments.host'));
  assert.ok(!found.includes('warning:missing_notation@specification.deployments.cluster'));
  assert.ok(found.includes('warning:missing_notation@specification.relationships.async'));
  assert.ok(!found.includes('warning:missing_notation@specification.relationships.sync'));
  assert.ok(!found.includes('warning:missing_notation@specification.relationships.plain'));
});

test('L1-to-L2 continuity handles split L2 slices and reports missing neighbors (#10)', () => {
  const model = {
    projectId: 'library',
    elements: {
      patron: { id: 'patron', kind: 'person', title: 'Patron', description: { txt: 'Borrows books.' } },
      catalog: { id: 'catalog', kind: 'external', title: 'Catalog', description: { txt: 'Book catalog.' } },
      mailer: { id: 'mailer', kind: 'external', title: 'Mailer', description: { txt: 'Sends emails.' } },
      billing: { id: 'billing', kind: 'external', title: 'Billing', description: { txt: 'Collects fines.' } },
      library: { id: 'library', kind: 'system', title: 'Library', description: { txt: 'Manages reservations.' } },
      'library.api': { id: 'library.api', kind: 'app', title: 'API', technology: 'Python', description: { txt: 'Handles HTTP.' } },
      'library.worker': { id: 'library.worker', kind: 'worker', title: 'Worker', technology: 'Python', description: { txt: 'Sends mail.' } },
    },
    relations: {},
    views: {
      context: {
        id: 'context', _type: 'element', title: 'L1 — Library context',
        nodes: [{ id: 'patron' }, { id: 'library' }, { id: 'catalog' }, { id: 'mailer' }, { id: 'billing' }],
        edges: [
          { id: 'e1', source: 'patron', target: 'library' },
          { id: 'e2', source: 'library', target: 'catalog' },
          { id: 'e3', source: 'library', target: 'mailer' },
          { id: 'e4', source: 'library', target: 'billing' },
        ],
      },
      l2Api: {
        id: 'l2Api', _type: 'element', viewOf: 'library', title: 'L2 — Library API slice',
        nodes: [{ id: 'library' }, { id: 'library.api' }, { id: 'patron' }, { id: 'catalog' }],
        edges: [],
      },
      l2Worker: {
        id: 'l2Worker', _type: 'element', viewOf: 'library', title: 'L2 — Library worker slice',
        nodes: [{ id: 'library' }, { id: 'library.worker' }, { id: 'mailer' }],
        edges: [],
      },
    },
  };

  const report = check(model);
  const continuity = report.findings.filter(item => item.code === 'l1_l2_continuity');
  assert.equal(continuity.length, 1);
  assert.match(continuity[0].message, /billing/);
  assert.match(continuity[0].message, /l2Api, l2Worker/);
});

test('static visibility, #infrastructure in L1/L2, picker duplication, and dynamic complexity (#10, #16)', () => {
  const manySteps = Array.from({ length: 16 }, (_, i) => ({
    id: `s${i}`,
    source: i < 6 ? 'api' : 'api',
    target: i < 6 ? 'api' : 'worker',
    label: i === 0
      ? 'Reacquire the hold token and expire stale leases before updating reservation state'
      : 'Send request',
  }));
  const model = {
    projectId: 'library',
    elements: {
      library: { id: 'library', kind: 'system', title: 'Library', description: { txt: 'Core system.' } },
      api: { id: 'api', kind: 'app', title: 'API', technology: 'Python', description: { txt: 'HTTP API.' } },
      worker: { id: 'worker', kind: 'worker', title: 'Worker', technology: 'Python', description: { txt: 'Background worker.' } },
      orphan: { id: 'orphan', kind: 'app', title: 'Orphan', technology: 'Go', description: { txt: 'Never shown.' } },
      opActor: { id: 'opActor', kind: 'person', tags: ['operational'], title: 'On-call', description: { txt: 'Runs playbooks.' } },
      ingress: { id: 'ingress', kind: 'app', tags: ['infrastructure'], title: 'Ingress', technology: 'NGINX', description: { txt: 'Routes HTTP.' } },
    },
    relations: {},
    views: {
      l2: {
        id: 'l2', _type: 'element', viewOf: 'library', title: 'Reservations / Reservations — L2 — Containers',
        nodes: [{ id: 'library' }, { id: 'api' }, { id: 'ingress' }],
        edges: [],
      },
      cleanFolder: {
        id: 'cleanFolder', _type: 'element', title: 'Reservations / L2 — Overview',
        nodes: [{ id: 'library' }, { id: 'api' }],
        edges: [],
      },
      busySeq: {
        id: 'busySeq', _type: 'dynamic', title: 'Reservations / Approval flow',
        nodes: [{ id: 'api' }, { id: 'worker' }, { id: 'opActor' }],
        edges: manySteps,
      },
    },
  };

  const report = check(model, { maxProjectDynamicSteps: 10 });
  assert.equal(report.valid, true);
  const found = codes(report);
  assert.ok(found.includes('warning:infrastructure_in_structural_view@model.views.l2.ingress'));
  assert.ok(found.includes('warning:duplicate_picker_prefix@model.views.l2'));
  assert.ok(!found.includes('warning:duplicate_picker_prefix@model.views.cleanFolder'));
  assert.ok(found.includes('warning:non_structural_only_element@model.elements.worker'));
  assert.ok(found.includes('warning:unreferenced_element@model.elements.orphan'));
  assert.ok(!found.includes('warning:non_structural_only_element@model.elements.opActor'));
  assert.ok(!found.includes('warning:non_structural_only_element@model.elements.ingress'));
  assert.ok(found.includes('warning:complex_dynamic_view@model.views.busySeq'));
  assert.ok(found.includes('warning:excessive_self_loops@model.views.busySeq'));
  assert.ok(found.includes('warning:verbose_label@model.views.busySeq.edges.0'));
  assert.ok(found.includes('warning:high_total_dynamic_steps@model.views'));
});

test('configurable limits, effective limits metadata, and per-code rule overrides (#28)', () => {
  const buildSequenceViews = (count, stepsPerView) => {
    const views = {
      context: {
        id: 'context', _type: 'element', title: 'L1 — Workflow context',
        nodes: [{ id: 'api' }, { id: 'worker' }],
        edges: [{ id: 'e1', source: 'api', target: 'worker' }],
      },
    };
    for (let v = 0; v < count; v++) {
      views[`seq${v}`] = {
        id: `seq${v}`,
        _type: 'dynamic',
        title: `Workflow / Use case ${v}`,
        nodes: [{ id: 'api' }, { id: 'worker' }],
        edges: Array.from({ length: stepsPerView }, (_, s) => ({
          id: `s${v}_${s}`,
          source: s % 2 === 0 ? 'api' : 'worker',
          target: s % 2 === 0 ? 'worker' : 'api',
          label: 'Process order step',
        })),
      };
    }
    return views;
  };

  const model = {
    projectId: 'workflow',
    specification: {
      elements: {
        app: { notation: 'Application' },
        worker: { notation: 'Worker' },
      },
    },
    elements: {
      api: { id: 'api', kind: 'app', title: 'Order API', technology: 'TypeScript', description: { txt: 'Receives orders.' } },
      worker: { id: 'worker', kind: 'worker', title: 'Order worker', technology: 'TypeScript', description: { txt: 'Processes workflows.' } },
    },
    relations: {
      r1: { source: { model: 'api' }, target: { model: 'worker' }, title: 'Dispatches work' },
    },
    views: buildSequenceViews(16, 10), // 160 total dynamic steps (> 150 default), 10 per view (<= 15)
  };

  // Defaults stay unchanged when nothing is configured
  const defaults = check(model);
  assert.equal(defaults.valid, true);
  assert.deepEqual(defaults.limits, {
    viewWarning: 12,
    maxDynamicSteps: 15,
    maxLabelWords: 10,
    maxProjectDynamicSteps: 150,
  });
  assert.equal(defaults.configFile, null);
  assert.deepEqual(defaults.ruleOverrides, []);
  assert.equal(defaults.warnings, 1);
  assert.equal(defaults.infos, 0);
  assert.equal(defaults.suppressed, 0);
  assert.deepEqual(codes(defaults), ['warning:high_total_dynamic_steps@model.views']);

  // Raising maxProjectDynamicSteps clears the warning and reports effective limits
  const raised = check(model, { maxProjectDynamicSteps: 200 });
  assert.equal(raised.valid, true);
  assert.equal(raised.warnings, 0);
  assert.equal(raised.limits.maxProjectDynamicSteps, 200);
  assert.deepEqual(raised.findings, []);

  // Downgrading to info keeps finding visible with overrideReason while keeping warnings == 0
  const infoReason = 'Order engine documents 16 stakeholder use cases by design';
  const asInfo = check(model, {
    rules: { high_total_dynamic_steps: { severity: 'info', reason: infoReason } },
  });
  assert.equal(asInfo.valid, true);
  assert.equal(asInfo.warnings, 0);
  assert.equal(asInfo.infos, 1);
  assert.equal(asInfo.suppressed, 0);
  assert.equal(asInfo.findings.length, 1);
  assert.equal(asInfo.findings[0].severity, 'info');
  assert.equal(asInfo.findings[0].code, 'high_total_dynamic_steps');
  assert.equal(asInfo.findings[0].overrideReason, infoReason);
  assert.deepEqual(asInfo.ruleOverrides, [
    { code: 'high_total_dynamic_steps', severity: 'info', reason: infoReason, affectedCount: 1 },
  ]);

  // Turning rule off suppresses the finding and echoes the suppression reason and count
  const offReason = 'Project tracks per-view complexity only';
  const asOff = check(model, {
    rules: {
      high_total_dynamic_steps: { severity: 'off', reason: offReason },
      noop_predicate: { severity: 'off', reason: 'Suppressed extra finding test' },
    },
    extraFindings: [{
      severity: 'warning',
      code: 'noop_predicate',
      location: 'architecture/model.c4:10:5',
      view: 'context',
      message: 'No-op predicate',
    }],
  });
  assert.equal(asOff.valid, true);
  assert.equal(asOff.warnings, 0);
  assert.equal(asOff.infos, 0);
  assert.equal(asOff.suppressed, 2);
  assert.deepEqual(asOff.findings, []);
  assert.deepEqual(asOff.ruleOverrides, [
    { code: 'high_total_dynamic_steps', severity: 'off', reason: offReason, affectedCount: 1 },
    { code: 'noop_predicate', severity: 'off', reason: 'Suppressed extra finding test', affectedCount: 1 },
  ]);

  // viewWarning threshold is reflected in large_view finding message
  const large = check({
    ...model,
    views: {
      context: {
        id: 'context', _type: 'element', title: 'L1 — Workflow context',
        nodes: [{ id: 'api' }, { id: 'worker' }],
        edges: [],
      },
    },
  }, { viewWarning: 1 });
  assert.equal(large.warnings, 1);
  assert.equal(large.findings[0].code, 'large_view');
  assert.match(large.findings[0].message, /2 nodes \(threshold 1\)/);

  // Guardrails: cannot override errors, unknown codes, empty reasons, or non-positive limits
  assert.throws(() => check(model, {
    rules: { dangling_relation: { severity: 'off', reason: 'Attempt to suppress error' } },
  }), /not a configurable advisory code/);
  assert.throws(() => check(model, {
    rules: { high_total_dynamic_steps: { severity: 'off', reason: '   ' } },
  }), /non-empty reason/);
  assert.throws(() => check(model, { maxProjectDynamicSteps: 0 }), /positive integer/);
});

test('adviseLandingPageInclude catches stale view IDs and unmatched tags without flagging curated omissions (#38)', () => {
  const views = {
    index: { id: 'index', _type: 'element', title: 'Library context', tags: ['entry'] },
    reserve: { id: 'reserve', _type: 'dynamic', title: 'Reserve a book', tags: [] },
    detail: { id: 'detail', _type: 'element', title: 'Library detail', tags: [] },
  };
  const findings = adviseLandingPageInclude('reader-fixture', ['index', 'retiredFlow', '#entry', '#ghostTag', 'reserve'], views);
  assert.equal(findings.length, 2);
  assert.equal(findings[0].severity, 'warning');
  assert.equal(findings[0].code, 'stale_landing_page_view');
  assert.match(findings[0].message, /retiredFlow/);
  assert.equal(findings[1].code, 'stale_landing_page_view');
  assert.match(findings[1].message, /#ghostTag/);

  // Removing stale entries clears findings even when real detail view stays off landingPage.include
  const clean = adviseLandingPageInclude('reader-fixture', ['index', '#entry', 'reserve'], views);
  assert.deepEqual(clean, []);
});
