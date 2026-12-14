# Task Specification

## Task Shape

- **Shape**: single-full

## Goals

- Make the existing gogame tournament management screen useful for daily operations by surfacing status, schedule, field size, blind progress, entry terms, and financial exceptions.
- Present runtime inspection and payment/refund/prize progress as structured readable details.
- Preserve existing API paths, permission scope, and confirmation requirements for financial or terminal actions.

## Non-Goals

- Add backend endpoints or change tournament business rules.
- Modify the existing NewAdminclient or web-api `config.yaml` edits.
- Move the page into the gogame Node repository.

## Constraints

- The page belongs in `D:\project\gogames\NewAdminclient`; API remains in `D:\project\gogames\web-api`.
- Reuse existing Vue 2, Element UI, tournament APIs, and DOM-rendering modules.
- The external project is outside the writable workspace and requires sandbox approval before edits/build output.

## Deliverables

- Tournament overview cards, search and status/finance filters, richer match rows, structured runtime details, and clearer styling.
- Build validation for NewAdminclient.

## Done-When

- [ ] Existing tournament API workflows still work through the page.
- [ ] Runtime and finance data display as structured detail rather than raw JSON or a single text line.
- [ ] NewAdminclient production build passes.

## Final Validation Command

```powershell
npm run build
```
