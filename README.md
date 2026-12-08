# roy-fhircast

[Roy](https://radoverlay.com) by RadOverlay is an AI reporting assistant for radiology.

This repository is a link between Roy and the web application that holds the report, such as a PACS, RIS or worklist.
A radiologist writes and signs the report in Roy while that application remains the system of record.

The link implements a subset of [FHIRcast 3.0.0](https://fhircast.hl7.org/) and uses its terms.
Roy Desktop runs the hub, on the radiologist's machine.
The web application is a subscriber, connecting to the hub from the browser.

The subscriber tells Roy which report is open.
Roy sends back the report text, and the sign, preliminary, addendum and discard actions.
The subscriber stores the drafts, signs under its own session, and delivers the report.

In [IHE IRA](https://profiles.ihe.net/RAD/IRA/) terms, Roy is the Hub and the Report Creator, and the subscriber opens the report context as a Worklist Client or Image Display would.
The link follows the IRA events where practical.
It does not claim complete conformance to FHIRcast or IRA.

## Status

This repository is experimental.
It could become a way for other applications to integrate with Roy, but that is still to be determined.
Nothing here is stable yet.

Planned contents:

- a written specification of the protocol
- a browser client for subscribers, in TypeScript
- a stand-in hub that plays Roy's side, for developing without Roy Desktop
- test scenarios that define the expected exchanges
- a minimal example page

## Development

Requires Node 26 or later and [pnpm](https://pnpm.io/).

```sh
pnpm install        # also installs the Git hooks
pnpm run check      # format check and lint
pnpm run format     # format in place
pnpm run typecheck
pnpm run test
```

## License

This repository is released under a [Blue Oak Model License 1.0.0](LICENSE.md).
Contributions are accepted under this license.
