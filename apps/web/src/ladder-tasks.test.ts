import { describe, it, expect } from 'vitest';
import { ESTIMATE_TASKS } from '@ops/tasks';
import { M3_TASKS } from './logic/m3-tasks.js';
import { F_TASKS, generateFData, scoreF } from './logic/f-mode.js';
import { scoreM3Fit, type M3Model } from './logic/m3.js';
import { demandSeries } from '@ops/solver';

function correctModel(task: typeof M3_TASKS[number]): M3Model {
  const stations = task.trueNet.nodes.filter(n=>n.kind==='station').map((n:any)=>({
    id:n.id, serviceMean:n.service.mean, serviceCv:n.service.kind==='lognormal'?n.service.cv:1, servers:n.servers,
  }));
  const edges:any[]=[];
  for(const n of task.trueNet.nodes) if(n.kind==='station') for(const e of (n as any).out) edges.push({from:n.id,to:e.to,prob:e.prob});
  const src = task.trueNet.nodes.find(n=>n.kind==='source') as any;
  return { sourceRoute: src.route, stations, edges };
}

describe('Ф12: все curated 4/уровень валидны', () => {
  it('estimate=4, M3=4 абстрактных + бизнес-задачи Ф54, F=4', () => {
    expect(ESTIMATE_TASKS.length).toBe(4);
    /* The original four (abstract legends) are in place; beyond them the list holds
       tasks on the owner's measured material (`business-tasks.ts`) — they are
       counted separately so that adding a new task does not blur the old lock. */
    expect(M3_TASKS.filter((t) => !t.id.startsWith('m3-sales')).length).toBe(4);
    expect(M3_TASKS.length).toBeGreaterThan(4);
    expect(F_TASKS.length).toBe(4);
  });
  it('ВСЕ M3-задачи (включая бизнес-сцены): верная модель проходит fit', () => {
    for(const t of M3_TASKS){
      const r = scoreM3Fit(correctModel(t), t);
      expect(r.fit, `${t.id}: ${JSON.stringify(r.verdicts.map(v=>v.metric+':'+v.ok))}`).toBe(true);
    }
  });
  it('ВСЕ 4 F-задачи: прогноз-паттерн бьёт бейслайн (pass)', () => {
    for(const t of F_TASKS){
      const d = generateFData(t);
      const s = demandSeries(t.spec, t.trainLen+t.horizon, t.seed);
      const truth = s.truthLevel.slice(t.trainLen);
      const r = scoreF(t, truth, 8, d);
      expect(r.pass, `${t.id}: pin ${r.pinball.toFixed(2)} vs base ${r.pinballBaseline.toFixed(2)}`).toBe(true);
    }
  });
});
