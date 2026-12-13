// The doctor's service, running in its own thread. It keeps the BLS secret key;
// the page only ever gets bytes back from it.
import { Judge } from '../lib/papsi.js';
import { judgeKeygen } from '../lib/crypto.js';
import { judgeService } from '../lib/services.js';
import { host } from './worker-host.js';

let judge, svc;
host(() => svc, {
  init({ p }) {
    const k = judgeKeygen();
    judge = new Judge({ ...k, p });
    svc = judgeService(judge);
    return true;
  },
  setP(p) { judge.p = p; return true; },
  registerLab(hospitalId, pk) { judge.registerLab(hospitalId, new Uint8Array(pk)); return true; },
});
