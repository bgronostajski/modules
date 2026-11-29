# Route matrix

What a client that follows no redirect gets from the merged site today, recorded before the rewrite to one Worker (spec `docs/specs/2026-11-29-unified-astro-emdash.md`, Step 1.1). One file per layout, one row per request.

| File           | Build                                                        | Where it runs                               |
| -------------- | ------------------------------------------------------------ | ------------------------------------------- |
| `indexed.json` | merged, indexed                                              | `www.openmercato.com` after the www switch. |
| `noindex.json` | merged, `PAGES_NOINDEX=1`                                    | The branch alias `www-preview`.             |
| `served.json`  | merged, `PAGES_SERVE_ORIGIN=https://modules.openmercato.com` | Production today.                           |

Every variant is built with `SITE_URL=https://www.openmercato.com BASE_PATH=/run HOME_PATH=/modules PAGES_MERGED=1` and the `MCP_URL` production names. Every route of `ROUTES` in `test/pages/route-matrix.ts` is asked on every host of `HOSTS`: `www.openmercato.com`, `modules.openmercato.com`, `templates.openmercato.com` and `open-mercato-modules.pages.dev`. The last one stands for a deployment address of the Pages project. A Worker has no such host, so what its rows become there is a decision of the work package that moves the hosts.

## A row

- `host`, `method`, `path`: the request. The host goes in the `Host` header, the path is sent as written.
- `status`, and `location` as an absolute address. A relative `Location` is resolved on the host of the request, and that host is always read as `https`, because a local server answers over `http`.
- `contentType`, `cacheControl`, `xRobotsTag`, `cors` (`Access-Control-Allow-Origin`), `strictTransportSecurity`, `xFrameOptions`, `xContentTypeOptions`. A header the answer did not carry has no key.
- A redirect keeps its status, its `location` and its headers only. The `Content-Type` and the body a server writes under a `Location` are its own and no client reads them.
- `bytes` and `sha256` of the body. In a text body the parts listed under `volatile` in the file are replaced by their name first, and `stripped` names the ones that matched. Today that is the year of the footer.
- `html`: the title, the canonical address and the robots meta of a page.
- The two `/_astro/<stylesheet>.css` rows ask for the first stylesheet the home page of that section links. Its name changes with the styles, so the row keeps the status and the headers only. Status `0` means no host served a page that links one, and no request was made.

## Inputs

The builds read `test/fixtures/data` with the template fixture on top, `www/content` of the checkout, a fixed clock and a fixed footer commit (`test/pages/route-matrix-build.ts`). Two builds of one commit give the same rows. A change of a page, of the content or of the fixtures changes the hashes of the pages it touches.

## Check a build

```sh
node test/pages/route-matrix-build.ts
ROUTE_MATRIX=1 yarn vitest run test/pages/route-matrix.test.ts
```

The first command builds the three variants into `out/route-matrix/` (six Astro builds, heavy: run it on Cezar, under the build lock, never beside another build of the same checkout). The second serves each one with `wrangler pages dev` and compares every row in two checks: `answer` (status, `location`, headers and `html`) and `body` (`bytes`, `sha256`, `stripped`). A build that renders the pages anew fails the `body` checks of the pages and still shows every answer that moved. Without `ROUTE_MATRIX=1` only the checks of the fixture files run, so `yarn test` needs no build.

## Regenerate

```sh
node test/pages/route-matrix-build.ts --write
git diff --stat test/fixtures/route-matrix
```

Read the diff before committing it. A changed `sha256` on a page the pull request edits is expected. A changed `status`, `location` or header is a change of the public contract and belongs in the pull request description.

No workflow runs the served check, so the fixtures follow `www/content` and the pages only when someone regenerates them. Before comparing another server, regenerate on the base commit with the Pages build and commit that alone. The differences left are then the other server's.

## Check another server

The rows do not know how the build is served. To check the one Worker, serve its build locally and name the address:

```sh
ROUTE_MATRIX=1 ROUTE_MATRIX_URL=http://127.0.0.1:8787 ROUTE_MATRIX_VARIANT=indexed yarn vitest run test/pages/route-matrix.test.ts
```

The server must read the host of a request from its `Host` header, as `wrangler pages dev` does. Whether `wrangler dev` does so for a Worker with routes was not checked here. `ROUTE_MATRIX_URL` alone turns the check on, and it must be built from the same inputs (`BUILD_ENV`, `NOW` and `COMMIT` of the build script, the fixture data) for the file hashes to match.

## The emulator and the edge

`wrangler pages dev` is not Cloudflare Pages, so the rows of the two old hosts in `served.json` were compared once with the live hosts (29 Nov 2026, status and headers, bodies left out because live data is not the fixture). Of 138 rows (every one but the stylesheet rows), 120 were equal. Twelve differed in `cacheControl` only: the Cloudflare zone answers `public, max-age=14400, must-revalidate` for the file types it caches (`.svg`, `.png`, `robots.txt`), where the emulator and the build say `public, max-age=0, must-revalidate`. Six were the template and receipt addresses of the fixtures, which live data does not have. A server checked against the matrix is compared with the build's own value, not with the zone's.
