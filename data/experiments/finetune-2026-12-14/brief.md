# Writing questions for FabInsight (round 2, 14 December 2026)

FabInsight is a chat assistant for factories that run an MES (manufacturing execution system). People type questions in a chat box. It can:
- look things up in the MES database;
- compare, explain trends and investigate why something went wrong (root cause);
- export data to Excel;
- build dashboards with charts;
- build PowerPoint slide decks.

Your questions train and test a component that guesses, from the question alone, **how much work answering it will take**, so the right model size is used. **Variety matters more than anything else**: easy and hard, short and long, tidy and messy, different people, different factories, different words.

About 3,400 questions were written before. **Do not repeat them or write near-copies.** To see what exists, run (from `C:\Users\Chetan\Desktop\fabinsight-poc`):

    python -I data/experiments/finetune-2026-12-14/sample-old.py <kind or word> [how many]

for example `... sample-old.py root_cause 60` or `... sample-old.py excel 40`. Look before you write, then go somewhere new: other words, other data, other shapes of request.

## FAB-7, the demo wafer fab (the data FabInsight has today; "now" is 1 December 2026, times UTC)

- **Products** (id, what it is, customer): MCU-40LP 40nm low-power microcontroller (Nordwave Systems); PMIC-180 180nm power management IC (Voltera Power); SENSOR-90 90nm image sensor (Optisense); RF-65 65nm RF transceiver (Skylink RF); DRV-130 130nm display driver (Lumen Display). Each has die per wafer and a target yield %.
- **Route steps in order** [area]: Pre-Clean [WET], Field Oxidation [DIFF], Active Litho [LITHO], Active Etch [ETCH], Well Implant [IMPLANT], Anneal [DIFF], Gate Litho [LITHO], Gate Etch [ETCH], Gate CD Measure [METRO], Spacer Deposition [CVD], Contact Litho [LITHO], Contact Etch [ETCH], Metal Deposition [CVD], Metal CMP [CMP], Final Inspection [METRO], Wafer Probe [TEST]. Each has a standard process time.
- **Tools**: WET01-02 wet benches, FUR01-04 furnaces, SCN01-04 DUV scanners, ETC01-05 plasma etchers, IMP01-02 implanters, CVD01-03 CVD chambers, CMP01-02 polishers, MET01-02 CD-SEM/inspection, PRB01-03 probers. States: Productive, Standby, Down-Scheduled, Down-Unscheduled, Engineering, with a history of state events, reasons and durations (PMs, alarms, faults).
- **Lots**: about 280, ids L26001-L26283: product, wafer qty, priority (Normal, High, Hot), status (Active, Completed, OnHold, Scrapped), current step and tool, start, step arrival, due and completed times. Lot history: every move-in/move-out with tool, time, wafer count, operator; holds, releases, scraps.
- **Holds**: reason (Customer Request, Equipment Issue, Engineering Request, SPC Violation, Metrology OOS, Defect Excursion), hold and release time, who, comment.
- **Yield** per lot (wafers tested, total and good die, yield %). **Defect inspections** per lot, step and tool: Residue, Particle, Void, Scratch, Pattern, with counts.

## Other factories and MES systems (for writers asked to use them)

FabInsight will be pointed at other sites. Questions there use that site's own words, for example:
- **Siemens Opcenter / Camstar (discrete, electronics, medical devices):** containers, work orders, production orders, resources, specs, workflows, routes, operations, NCRs (nonconformance reports), dispositions, MRB, genealogy, serial numbers, e-signatures, travellers, labour hours, OEE, first pass yield, rework, scrap codes, SMT lines, pick-and-place, reflow, AOI, ICT, functional test.
- **Laser and photonics plants (like Lumentum):** InP and GaAs epi wafers, MOCVD reactors, laser bars, chips, chip on carrier (CoC), facet coating, burn-in racks, LIV test, threshold current, slope efficiency, wavelength binning, side-mode suppression, fibre coupling, TOSA/ROSA, pump lasers, VCSELs, transceiver modules, quarantined lots.
- **Other MES and factories:** SAP ME / Digital Manufacturing, Rockwell FactoryTalk, Critical Manufacturing, Applied SmartFactory, PROMIS, Apriso; pharma batches and electronic batch records, battery cells (formation, ageing), automotive assembly (stations, takt time, andon, torque), PCB assembly, packaging and test (OSAT: die attach, wire bond, mould, final test, bins).

Invent believable ids and names for these (work order WO-55210, resource SMT-L3-PNP2, reactor R4, bar EP-7731-B12). Never use real people's names or real customer data.

## The kinds of question (use exactly these `kind` labels)

| kind | what it is |
|---|---|
| greeting | hello, thanks, small talk, "what can you do?", "who are you?" |
| lookup | a fact, count, list or ranking straight from the data |
| analysis | a comparison, a trend, an explanation, a what-if, a forecast, a recommendation |
| root_cause | find out why something happened |
| export | put data into an Excel or CSV file |
| dashboard | build a dashboard or a set of charts |
| deck | build a PowerPoint slide deck |
| followup | a short chat: 2 to 5 messages, each leaning on the ones before ("and for last week?", "why?", "put that in a slide") |

The kind is only your own tag. Another model scores the work each question needs, so pick the closest kind and don't worry about edge cases.

## How to write

- Write like real people in a chat box: polite and complete; terse and lower-case with abbreviations; a few typos; voice-typed run-on sentences; non-native English; context first, then the ask ("I'm prepping for the 9am with the customer, ...").
- Vary everything: length (1 to 80 words), people (operators, shift leads, process, equipment, yield and quality engineers, planners, managers, account managers, IT and data people), time windows, which data they touch, how many things they ask for at once.
- Include small and big work: one number, a short list, a grouped table, a comparison, a multi-source investigation, a quick chart, a full monthly review deck.
- Include requests whose words mislead: "why is L26001 on hold?" just reads the hold reason; "explain how you'd export this" isn't an export; "what's on the dashboard?" isn't building one; "quick deck, one slide" is small; a polite long message that asks for one number.
- Occasionally mention something that doesn't exist (ETC09, lot L27500, a product nobody makes), as real users do.
- English only. No numbering or bullet characters inside the questions.

## Output

Write JSON files into `C:\Users\Chetan\Desktop\fabinsight-poc\data\experiments\finetune-2026-12-14\writers\`, named `writer-<letter>-part<N>.json`, at most 200 threads each, with this shape and nothing else:

```json
{ "threads": [
  { "id": "nH0001", "kind": "lookup", "questions": ["How many lots are on hold right now?"] },
  { "id": "nH0002", "kind": "followup", "questions": ["Which etcher had the most downtime last week?", "why?", "ok put that in a slide for the morning meeting"] }
] }
```

- Ids: `n`, your writer letter, and a 4-digit number, unique across your files.
- Every thread except `followup` has exactly one question. `followup` threads have 2 to 5.
- After each file, check it (it also flags exact copies of old questions and repeats across your files):

      node data/experiments/finetune-2026-12-14/check.mjs <your letter>

  Fix anything it reports, then go on.
