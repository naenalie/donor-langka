import { Judge, Bank, Hospital, runMatch } from '../docs/lib/papsi.js';
import { judgeKeygen, lab } from '../docs/lib/crypto.js';
import { syntheticDonors } from '../docs/lib/blood.js';
import { judgeService, bankService } from '../docs/lib/services.js';
import { meter, localSend } from '../docs/lib/client.js';

// Doctor, bank and one hospital wired together in-process through the real
// (route, bytes) handlers, so tests exercise the same encoding as HTTP.
export function setup({ p = 0.5, donors = 120, seed = 7, judgeEpoch, bankEpoch, hospitalId = 'RS-UJI' } = {}) {
  const k = judgeKeygen();
  const L = lab.keygen();
  const judge = new Judge({ ...k, p, ...(judgeEpoch && { epoch: judgeEpoch }) });
  judge.registerLab(hospitalId, L.pk);
  const bank = new Bank({ donors: Array.isArray(donors) ? donors : syntheticDonors(donors, seed), judgePk: k.pk, ...(bankEpoch && { epoch: bankEpoch }) });
  const m = meter();
  const seen = { judge: [], bank: [] };
  const raw = m.wrap(localSend({ judge: judgeService(judge), bank: bankService(bank) }));
  const call = async (route, msg) => { seen[route.split('/')[0]].push({ route, msg }); return raw(route, msg); };
  const hospital = (id = hospitalId, epoch) => new Hospital({ id, labSk: L.sk, ...(epoch && { epoch }) });
  const run = (patients, opts = {}) => runMatch({ hospital: opts.hospital || hospital(), patients, judgePk: k.pk, call, ...opts });
  return { judge, bank, lab: L, keys: k, call, meter: m, seen, hospital, run };
}
