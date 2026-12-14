// Use the same transition clock in the Studio test and compiled CLI subprocess.
const RealDate = Date;
const timestamp = '2026-12-13T01:23:45.000Z';
global.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [timestamp])); }
  static now() { return RealDate.now(); }
};
