// The blood bank's service, running in its own thread with the donor registry.
import { Bank } from '../lib/papsi.js';
import { G2 } from '../lib/crypto.js';
import { syntheticDonors } from '../lib/blood.js';
import { bankService } from '../lib/services.js';
import { host } from './worker-host.js';

let bank, svc;
host(() => svc, {
  init({ judgePk, donors, seed }) {
    bank = new Bank({ donors: syntheticDonors(donors, seed), judgePk: G2.fromBytes(new Uint8Array(judgePk)) });
    svc = bankService(bank);
    return bank.meta();
  },
});
