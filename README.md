# Donor Langka

**Rare blood donor matching without either side opening its list.** A hospital asks a blood bank whether it has compatible units for patients with rare blood needs (RhD-negative, Bombay phenotype, alloantibodies against C, c, E, K, Fy(a) or Jk(a)). The bank never learns which patients or which blood types were asked for. The hospital never sees the donor registry. Only requests that a supervising doctor has authorized can match, and the doctor only sees a random fraction of them.

Live demo (Bahasa Indonesia): **https://naenalie.github.io/donor-langka/**

The demo runs the doctor's service and the bank's service in two Web Workers inside your tab, so it works on GitHub Pages. The same service code also runs as a Node.js HTTP back end (`npm start`).

![CI](https://github.com/naenalie/donor-langka/actions/workflows/ci.yml/badge.svg)

---

## 1. Background

A patient who has formed antibodies against red-cell antigens, or who is RhD-negative or Bombay (Oh), can only be transfused with blood that lacks those antigens. A single hospital rarely holds such units, so its blood service calls other banks and asks. Today that request travels as a phone call, a chat message or a spreadsheet: either the hospital sends its patient list (medical record numbers, blood types, antibody findings) or the bank shares its list of rare donors. Both lists are health data about people who did not agree to that disclosure, and nothing in the exchange stops a requester from asking for every combination to map a registry.

Private Set Intersection (PSI) lets two parties learn only the items they have in common. Plain PSI is not enough here, because a hospital could put every possible request into its set and learn the bank's whole stock profile. **Authorized** PSI adds a judge who signs the client's items, so only signed items can match. Falzon and Markatou (PoPETS 2025) introduce **Partially-Authorized PSI**: the judge checks only a random fraction *p* of the client's items, signs all of them blind, and the client is caught with known probability if it padded its set with items it had no right to ask for. Their paper names blood donor matching as one application but does not build it.

## 2. Related work and how this differs

| Work | What it does | Difference |
|---|---|---|
| Falzon & Markatou, *Re-visiting Authorized Private Set Intersection: A New Privacy-Preserving Variant and Two Protocols*, PoPETS 2025 ([eprint 2024/1579](https://eprint.iacr.org/2024/1579)) | Defines Partial-APSI, gives the pairing-based protocol used here (their Fig. 3), proves security, generic C++ prototype | This project is an application of that protocol: a domain model for red-cell compatibility, a three-service back end, a browser demo and measurements. The protocol code is written from the paper, not ported. |
| Koster et al., bandwidth-efficient Partial-APSI ([eprint 2025/2132](https://eprint.iacr.org/2025/2132), [code](https://github.com/TjitskeKoster/Bandwidth_Efficient_Partially_Authorized_PSI)) | A cheaper Partial-APSI variant and a game-theoretic analysis of rational clients | Generic protocol code, no medical application. |
| Birka et al., SPIKE ([BMC Med Inform Decis Mak 2022](https://pmc.ncbi.nlm.nih.gov/articles/PMC9502669)) and earlier privacy-preserving kidney exchange | Secure computation of kidney exchange cycles between transplant centres | Different organ, different problem (cycle finding), no authorization by a judge. |
| Blood-donor apps on GitHub (for example BloodConnect, rare donor networks) | Donor registration and search by blood type and city | Search runs on plain data held by the operator; "privacy" means hiding phone numbers, not hiding the query or the registry. |

Searched (13 Dec 2026): GitHub repositories and code, Google Scholar and the web in English and Indonesian, Indonesian thesis repositories. No open application of authorized PSI to blood donor matching was found.

## 3. Contribution

- A **request-key encoding of red-cell compatibility** that turns "which donors can this patient receive?" into set intersection: 10 recipient types (ABO incl. Bombay × RhD) × 64 antigen-avoidance sets = 640 keys. The bank's set is every key its current stock can serve; one hospital key per distinct patient need.
- An implementation of Partial-APSI (Fig. 3) on BLS12-381 with an **exponent-equality argument** written for this project: the |I| opened commitments are folded with Fiat-Shamir weights into one 64-byte Chaum-Pedersen style proof.
- The judge's "check" made concrete: each opened request must carry an Ed25519 attestation from the hospital's immunohaematology lab (an antibody screen result). A request invented to probe the registry has none.
- Changes that keep the paper's equations but fit this use:
  - `H1(key ‖ hospital id ‖ epoch)`: a doctor's signature works for one hospital and one day only, and the bank needs no hospital login, because a stolen signature matches nothing under another id;
  - the bank answers each key with a 16-byte tag and an 8-byte encrypted label (units available, number of donors, shortest shelf life) derived from the pairing output, instead of the 576-byte GT element: **23× smaller** reply;
  - a fresh OPRF blinding factor per key, and optional padding of the bank's set to the whole 640-key universe so the hospital does not learn how many kinds of units are in stock;
  - batch verification of the doctor's signatures (two pairings for any n).
- Two deployments of the same handlers: Node HTTP (one process, or `ROLE=judge` / `ROLE=bank` on separate machines) and Web Workers for the static demo.
- Tests for correctness against a plaintext oracle, binding, forgery, expiry, sampling and transcript properties; a benchmark.

## 4. Method

### Architecture

```mermaid
flowchart LR
  subgraph RS["Hospital (browser or CLI)"]
    UI["patients + lab attestations"] --> HC["Hospital client<br/>r, commitments, σ"]
  end
  subgraph J["Doctor service (judge)"]
    JA["POST /api/judge/begin<br/>POST /api/judge/finish"] --> JK["BLS key sk, pk<br/>lab key registry<br/>audit log (opened items only)"]
  end
  subgraph B["Blood bank service (server)"]
    BA["POST /api/bank/start<br/>POST /api/bank/finish"] --> BR["donor registry<br/>→ servable keys + labels"]
  end
  HC -- "1 commitments rH1(x)" --> JA
  JA -- "2 sample I" --> HC
  HC -- "3 opened x for I, lab sigs, EEA proof" --> JA
  JA -- "4 σᵢ = sk·H2(rH1(xᵢ)) for all i" --> HC
  HC -- "5 hospital id, epoch" --> BA
  BA -- "6 βⱼH1(yⱼ) (+ dummies), shuffled" --> HC
  HC -- "7 r·(each point)" --> BA
  BA -- "8 S = s·g₂, (tag, label ⊕ pad) per key" --> HC
```

| Endpoint | Purpose |
|---|---|
| `GET /api/judge/meta` | doctor's G2 public key, sampling fraction *p*, current epoch |
| `POST /api/judge/begin` | hospital id, epoch, commitments → session, sampled indices |
| `POST /api/judge/finish` | opened keys + lab attestations + EEA proof → signatures for all, or refusal |
| `GET /api/judge/audit` | what the doctor has seen: counts and the opened keys only |
| `POST /api/judge/labs` | register a hospital lab's Ed25519 key (admin token) |
| `GET /api/bank/meta` | registry size, servable keys, universe size |
| `POST /api/bank/start` | hospital id, epoch, pad? → blinded keys |
| `POST /api/bank/finish` | evaluated points → session key and (tag, encrypted label) per key |
| `GET /api/bank/requests` | what the bank has received: counts only |

Messages use a small binary format (`docs/lib/wire.js`): a JSON header with byte strings moved to a blob area, so a 48-byte point costs 48 bytes. Storage for the Node server is a data directory: `judge.key`, `labs.json`, `audit.jsonl`, `donors.json` (synthetic, created on first run).

### Protocol

Groups: BLS12-381, G1 for hashed keys, commitments and signatures (48 bytes compressed), G2 for keys (96 bytes). H1 and H2 are RFC 9380 hash-to-curve with separate domain tags.

**Authorize** (hospital ↔ doctor). The hospital picks a random scalar *r* and sends `cᵢ = r·H1(xᵢ ‖ id ‖ epoch)` for each distinct request key. The doctor samples a set *I* of ⌈pn⌉ indices. The hospital opens `xᵢ` for *i* ∈ *I* with the lab's attestation and a proof that the opened `hᵢ = H1(xᵢ ‖ id ‖ epoch)` and the commitments share one exponent:

```
wᵢ = Hs(transcript, i)       H = Σ wᵢ hᵢ      C = Σ wᵢ cᵢ
k random, A = k·H, c = Hs(transcript, H, C, A), z = k + c·r      proof = (c, z)
verify: c == Hs(transcript, H, C, z·H − c·C)
```

If every opened key parses, every attestation verifies and the proof holds, the doctor returns `σᵢ = sk·H2(cᵢ)` for **all** *n* commitments, including the ones it never saw. Otherwise it refuses the whole batch. The hospital checks all signatures at once with random weights: `e(Σ wᵢσᵢ, g₂) = e(Σ wᵢH2(cᵢ), pk)`.

**Intersect** (hospital ↔ bank). The bank computes its set *Y* from the live registry, blinds each key with its own `βⱼ`, optionally adds random points up to 640, shuffles, and sends `βⱼ·H1(yⱼ ‖ id ‖ epoch)`. The hospital raises every point to *r*. The bank removes `βⱼ`, getting `dⱼ = r·H1(yⱼ ‖ …)`, picks a session scalar *s* and computes `gⱼ = e(H2(dⱼ), s·pk)`. It sends `S = s·g₂` and, per key, `tag = SHA-256("tag" ‖ gⱼ)[0..16]` and `label ⊕ SHA-256("pad" ‖ gⱼ)[0..8]`, shuffled again. The hospital computes `e(σᵢ, S)` for its own keys; since `e(sk·H2(cᵢ), s·g₂) = e(H2(cᵢ), s·pk)`, the tags agree exactly when `xᵢ = yⱼ`. A hit decrypts the label; the label's 2-byte constant marks a correct decryption.

**Who learns what.**

| Party | Learns | Does not learn |
|---|---|---|
| Hospital | for each of its authorized keys: whether the bank can serve it, units, donors, shortest shelf life; |Y| unless padded | anything about keys it did not ask for; any donor identity |
| Doctor | n, and the ⌈pn⌉ opened keys with their record numbers | the other n − ⌈pn⌉ keys (DDH in G1) |
| Bank | hospital id, epoch, that a query happened | the hospital's keys, how many it has, which matched (it receives nothing after step 7) |

Threat model as in the paper: semi-honest doctor and bank, input-malicious hospital. Not covered: a doctor and a bank that collude (together they can test commitments against the bank's evaluation oracle), a malicious bank that lies about stock, and rate limiting of repeated queries; see section 6.

### Code map

| File | Role |
|---|---|
| `docs/lib/blood.js` | ABO/RhD/Bombay and antigen rules, canonical request keys, servable-key computation, synthetic data |
| `docs/lib/crypto.js` | H1, H2, signatures and batch check, EEA proof, GT tag/pad derivation, lab attestation |
| `docs/lib/papsi.js` | `Judge`, `Bank`, `Hospital` and `runMatch` (message order) |
| `docs/lib/services.js` | (method, route, bytes) handlers used by both HTTP and Workers |
| `docs/lib/wire.js`, `docs/lib/client.js` | binary format, metered transports |
| `server/app.mjs` | Node HTTP back end, storage, static files |
| `docs/js/*` | demo page, two service workers |
| `docs/vendor/noble.js` | bundled [@noble/curves](https://github.com/paulmillr/noble-curves) and @noble/hashes 2.5.0 (curve arithmetic only), see `docs/vendor/README.md` |

## 5. Evaluation

Run `npm test` (23 tests) and `npm run bench`. Results from `bench/results.md`, Intel Xeon (cloud VM, 4 vCPU), Node 22, one thread:

| donors | keys sent by bank | requests n | p | padded | doctor s | bank s | hospital s | total s | total KB | bank reply KB | same reply with GT elements KB | wrong answers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 3000 | 368 | 1 | 0.25 | no | 0.02 | 7.80 | 1.44 | 9.26 | 44.0 | 8.8 | 207.1 | 0 / 1 |
| 3000 | 368 | 10 | 0.25 | no | 0.09 | 7.93 | 1.68 | 9.71 | 45.2 | 8.8 | 207.1 | 0 / 10 |
| 3000 | 368 | 50 | 0.25 | no | 0.39 | 7.67 | 2.54 | 10.61 | 50.4 | 8.8 | 207.1 | 0 / 50 |
| 3000 | 368 | 10 | 1 | no | 0.14 | 7.80 | 1.68 | 9.62 | 46.1 | 8.8 | 207.1 | 0 / 10 |
| 3000 | 640 | 10 | 0.25 | yes | 0.09 | 8.08 | 2.72 | 10.88 | 77.0 | 15.2 | 360.1 | 0 / 10 |
| 10000 | 464 | 10 | 0.25 | no | 0.09 | 10.03 | 2.01 | 12.13 | 56.4 | 11.0 | 261.1 | 0 / 10 |

What the numbers say:

- **Correct**: every answer in every run equals the plaintext oracle (bank units and labels included); the test suite checks this on more random instances.
- **Cost is set by the bank's set, not the hospital's**: going from 1 to 50 requests adds about 1.3 s, mostly the hospital's own pairings. The bank's cost is one hash-to-curve plus one pairing per servable key, about 21 ms per key here; it does not depend on n, which is also why the bank learns nothing from its own work.
- **Bandwidth**: a whole match is 44 to 77 KB. Sending 24 bytes per key instead of a GT element cuts the bank's reply from 207 KB to 8.8 KB.
- **Hiding the bank's stock profile** (padding to 640) costs +40% bytes and about +1 s, mostly on the hospital side; dummy keys need no pairing at the bank.
- **Authorization**: with 20 real requests and *k* invented ones, the chance the doctor opens at least one invented request (and refuses everything) matches the hypergeometric formula `1 − C(n−k, m)/C(n, m)`:

| p | invented k | opened | caught (formula) | caught (simulated) |
|---|---|---|---|---|
| 0.1 | 1 | 3 | 0.143 | 0.143 |
| 0.1 | 10 | 3 | 0.719 | 0.720 |
| 0.25 | 1 | 6 | 0.286 | 0.283 |
| 0.25 | 3 | 6 | 0.616 | 0.614 |
| 0.25 | 10 | 8 | 0.978 | 0.979 |
| 0.5 | 3 | 12 | 0.907 | 0.908 |

A hospital that wants to map a meaningful part of the 640-key universe has to add many keys, and is then caught almost surely even at p = 0.25, while honest batches show the doctor only a quarter of the patients.

Tests (`test/`): red-cell rules and brute-force check of servable keys; EEA proof completeness and soundness (mixed exponents, wrong context, swapped openings, tampered bytes); batch signature check; wire format; full runs against the plaintext oracle; padding; the bank's received messages do not depend on the hospital's set; the doctor's view holds only the sampled keys; refusal on a missing lab result; forged signatures never match; signatures do not transfer to another hospital id or another day; sampler frequency against the formula; malformed input; HTTP end to end with key persistence.

## 6. Limits

- Synthetic data only. Antigen frequencies are made up to keep rare combinations rare; they are not population data. This is not a medical device. A match means "the bank has units that should be compatible on paper"; crossmatching before transfusion is still required.
- The panel has six antigens (C, c, E, K, Fy(a), Jk(a)). Adding antigens doubles the key universe per antigen and the bank's cost with it; a production version would split the bank's set by region or hospital network.
- Collusion between doctor and bank, a bank that lies about its stock, and query rate limits are outside the protocol (the paper leaves full malicious security as future work). The bank does see that a given hospital asked on a given day.
- Lab attestation assumes the lab is separate from whoever writes the request; a hospital whose lab signs anything defeats the check.
- The demo's in-browser "servers" are for show: keys live in the Workers of one tab. The Node server is the real back end; hosting it online is not set up.

## Running

```
npm test               # 23 tests, about a minute
npm run bench          # writes bench/results.md
npm start              # http://localhost:8787 (page + both services)
npm run demo           # in another terminal: a hospital run over HTTP
```

Open `http://localhost:8787/?server=http://localhost:8787` to drive the page against the Node server. No npm install is needed; the only dependency is vendored.

## Credit

Protocol: Francesca Falzon and Evangelia Anna Markatou, "Re-visiting Authorized Private Set Intersection: A New Privacy-Preserving Variant and Two Protocols", Proceedings on Privacy Enhancing Technologies 2025. Curve arithmetic: noble-curves by Paul Miller (MIT). Everything else in this repository was written for it.

MIT licence.
