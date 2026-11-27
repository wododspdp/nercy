import { simulate } from '../../packages/core/src/sim.ts';
// Service STARTED inside the window (t=10) but ends at t=110 — beyond the horizon of 105.
// If `served` means "number of services completed in the window", it must be 0.
const r = simulate({nodes:[
  {id:'src',kind:'source',interarrival:{kind:'deterministic',mean:10},route:'A'},
  {id:'A',kind:'station',servers:1,service:{kind:'deterministic',mean:100},out:[{to:'sink',prob:1}]},
  {id:'sink',kind:'sink'},
]}, {seed:1,warmup:0,horizon:105});
console.log('served =', r.stations[0].served, '| завершений (departures) =', r.departures,
            '| Wq =', r.stations[0].Wq);
