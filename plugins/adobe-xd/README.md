# Adobe XD for Orca

Open **Adobe XD** from the status bar, paste a public XD share URL, and select
**Export preview**. The editor reuses the latest complete local preview for
the same share or screen and displays **Saved preview reused**. When the preview
is ready, choose **Open** and select Orca or the system browser. Root and grid
links export the entire share.
Screen links export one screen. Copied Specs and Variables links open the
corresponding screen or share. The plugin does not use Adobe credentials.

The sidebar shows the five most recent previews. Click a preview to open it
in Orca's browser tab, or right-click to choose a browser. Click **Export or manage**
in the sidebar header or choose **Open Adobe XD in Editor** from the command palette
to open the full-width editor.
The launcher uses the workspace grants to open a reusable
`.orca/Adobe XD` launcher in the current local workspace, so the main tab reads
**Adobe XD**. Existing `.adobe-xd-view` launchers still open in the Adobe XD
editor. The main launcher contains no share URLs or preview data.

**Saved previews** lists local exports, including exports made through the MCP.
Reusing a preview moves it to the top and keeps its original export date.
Click a saved preview to choose which browser opens it. **List** shows the export
date alongside the thumbnail. Right-click a preview for selection and deletion.
To remove previews and their assets in bulk, choose
**Manage**, select individual previews, Shift-click to select a range, or choose **Select all**, then choose
**Delete selected** and confirm. Older previews are under **Show all**.

To load the plugin from a checkout with Node.js 22.6 or newer:

```sh
npm ci --prefix plugins/adobe-xd/mcp
npm run build --prefix plugins/adobe-xd/mcp
orca plugin install plugins/adobe-xd/mcp/dist/orca-plugin
```

Review the access Orca prints, then rerun the install command it provides with
`--approve` and its fingerprint. The trusted worker downloads public XD share
data, writes HTML under the Orca application data folder, and calls Orca's
local CLI to open the generated preview.
The generated `mcp/dist/orca-plugin` folder contains the files needed for an
Orca folder install.

The installed plugin registers **Adobe XD** under **MCP Servers → From plugins**.
Start a new local Orca agent session to use it. The plugin uses the same
local bridge pattern as Asana and MantisBT, with no checkout path to configure.
If you have an older **Adobe XD** entry under **Yours**, remove that
standalone registration after the plugin-provided entry is available.
Pass a public Adobe XD share URL as `source`.

| URL | `inspect_xd` | `export_xd` |
| --- | --- | --- |
| `https://xd.adobe.com/view/<share>/` | Lists screens in XD order | Exports the full share and its HTML index |
| `https://xd.adobe.com/view/<share>/grid/` | Lists the same screens | Exports the same full share |
| `https://xd.adobe.com/view/<share>/screen/<screenId>/` | Inspects the selected screen | Exports just that screen |

Trailing slashes and query parameters are optional. In Adobe’s share manifest,
the screen URL ID matches the artboard `id`. A missing screen reports the
available artboard IDs and names. For root and grid URLs, use `artboard` to
select one screen by ID or exact name. On a screen URL, `artboard` must match
the screen already selected by that URL.

For public share root, grid and screen URLs, `export_xd` returns the latest
matching saved preview with `reused: true` when its files are available. Root
and grid links share the same gallery preview. Pass `refresh: true` to fetch
the current design and create a fresh export. Standalone manifest URLs, local
snapshots and explicit artboard selections from a root or grid resolve afresh.

Public manifest URLs and absolute snapshot directories are still accepted.
Snapshots contain `prototype.json`, `artboard.json`, `interactions.json`,
`globalResources.json` and cached images. Public share pages without manifest
data, password prompts and login flows are unsupported.

## Design data

All source-taking tools accept the same root, grid, screen, manifest and
snapshot forms. Component and variable tools use the entire available share
even when given a screen URL.

| Tool | Result |
| --- | --- |
| `list_components(source)` | One entry per symbol ID with its name, states, screens, observed instance count and whether its master is on a screen |
| `get_component(source, component)` | Component tree, per-state differences from default, example screen and node IDs, and candidate text, image, visibility and color overrides |
| `get_variables(source)` | Adobe-style `:root` variables and character-style classes, plus JSON colors, gradients, character styles and font usage |
| `get_specs(source, screen?, node?)` | Screen dimensions, colors and styles, or one layer’s bounds, typography, CSS with and without variables, component states and interactions |
| `get_layout(source, screen?)` | One screen as a layer tree with screen-coordinate bounds (as in `get_specs`) and constraints. Each component instance is one entry with its symbol ID, state and the text, image and hidden layers it shows, keyed by master layer ID |
| `export_component_states(source, component)` | An index and manifest plus absolute HTML and cropped PNG paths for all states with renderable geometry |

Pick components by symbol ID or exact catalog name. Layer specs accept a
node ID, exact layer name or exact text. Use the ID to disambiguate duplicate
names. A screen URL supplies the screen automatically. For CSS with variables,
`get_specs` also returns the referenced values. Specs use fixed geometry and
include the available constraints and padding from the share.

When a master is present on a screen, its geometry is used. Otherwise the
tool takes a representative instance tree and uses XD’s `syncMap` to align
layers across examples. The most common observed text, image, visibility and
color in each state supply the reference for candidate overrides. Those
differences are observations about published instances. Authored property
declarations and master or state geometry absent from the share are
unavailable. Layers without a mapping can be shown by position in the
representative tree. They are excluded from per-instance override inference.

The variables CSS uses assets and values they reference, while JSON includes
additional resources and usage. Custom naming and layer CSS are derived from
the share data. They may differ from copy text produced by Adobe’s editor
for formats or layer effects the exporter does not model.

State PNGs use the same headless browser as `verify_xd`. A state whose
geometry is missing has a null image and a reason. Each rendered state uses
an observed master or instance for that state. Resources, browser warnings
and verification reports are available alongside the images.

## Screen exports

Exports are created in the local Orca app data directory (`%LOCALAPPDATA%\Orca\Adobe XD\exports` on Windows, or
`~/.local/share/orca/adobe-xd/exports` elsewhere). Each export has a
fresh directory and uses a restrictive CSP. When the app data location uses a
directory alias, export results and saved history use the same resolved paths. A single-screen export embeds its images. No source
snapshot is modified. Adobe share URL tokens are used only for requests and
are not included in tool results or exported HTML. Missing images are listed
as warnings. Preview output uses fixed coordinates and does not run source
JavaScript.

A full share export has a root `index.html` with thumbnails, names and sizes.
Each screen opens directly at `screen-<id>.html` beside `index.html` and shared `assets/`,
containing content-addressed images and a color stylesheet. Keep that folder
structure when serving the export. The root `export.json` is a versioned
manifest with `version: 2`, the index and colors paths, and an ordered `screens`
array. Each entry has `id`, `name`, `size`, `page`, `thumbnail`, `outgoing`,
`warnings` and `adobeUrl`. Asset and screen paths are relative to the export root. A null
thumbnail or outgoing `page` means the asset or destination is unavailable.
`adobeUrl` is the screen on the public Adobe share, without any access token, and is
null for snapshot or manifest sources. Each page and the index link to it with
"Open in XD".
The `export_xd` result also provides absolute paths in `directory`, `html`,
and `manifest`. Its `screens` array provides each `id`, `name`, absolute
`html` path, and absolute `thumbnail` path when present. `report` remains an
alias for `manifest`.
Single-screen exports keep their original `index.html` entry and version 1
manifest. Tap and hover artboard transitions link to exported pages. Targets
outside the export and unsupported navigation triggers are reported and stay
inert. Component state interactions still run within the screen.

Previews resolve the family, weight and style requested by the XD design. They
try installed fonts by PostScript and full face name first. A `local()` face
only renders on machines where it is installed. Unresolved faces are requested
from Google Fonts and need network access. Only the family and variant are sent
in those requests. Font files are neither bundled nor embedded.

The preview loads each face before laying out text. If neither source supplies
a loadable face, the preview uses Arial/sans-serif and shows a missing-font
warning. `verify_xd` still checks the faces the browser actually loads and marks
the result incomplete when any is missing.

`export_xd` also checks font availability before returning. It reads family,
full-face and PostScript names from TrueType and OpenType fonts and collections
in Windows system and per-user font folders, macOS system and user font
folders, and Linux system and XDG user font folders. Fonts activated outside
those folders may still be available to the browser. It checks the same style
and weight against Google Fonts CSS2 without downloading font files. The
server caches the installed names and Google results for its lifetime.

The result and export manifest group font warnings by family. Each warning
lists the affected weights, italic flags and screen IDs and names.
`font-missing` means the exporter found neither a local match nor a confirmed
Google Fonts face. `font-local-only` means it found a local match, and other
machines should have the same face installed if Google Fonts is unavailable.
Network failures can leave Google availability unconfirmed. These export-time
findings reflect the machine and network at export time.

Auto-Animate uses the transition duration and supported easing from XD. It
interpolates supported styles on matched layers, including transforms, opacity,
and solid colors. Gradient changes, removed layers, and Adobe-specific effects
can differ. Hover verification exercises live nested controls with a real
pointer. The preview's built-in overlay remains the default Adobe artboard.

`verify_xd` accepts only export directories created by this server in its own
data directory. It uses disposable headless Chrome or Edge with a fresh
profile. `pass` means the supported checks passed; `complete` additionally
requires no unresolved states, unsupported shapes or missing resources.
For a share export it checks the index, including its links and thumbnails,
and every screen, using reduced motion for the batch. Individual screenshots
and verification reports are in `verification/`. Like Adobe's viewer, screen
screenshots are rendered at twice the pixel density and averaged down to the
artboard size, so text looks closer to the Adobe share.
Neither result promises pixel fidelity. Set `XD_CHROME_PATH` to choose a
browser executable when automatic discovery does not find one.

For standalone use without the Orca plugin, install Node.js 22+ and configure
a stdio MCP server with the absolute path to this checkout's launcher:

```json
{
  "name": "adobe-xd",
  "command": "node",
  "args": ["C:\\Code\\orca-plugin\\plugins\\adobe-xd\\mcp\\server.cjs"]
}
```

For standalone registration, keep the launcher path absolute and update it if
you move the checkout.

`mcp/server.cjs` keeps Orca’s absolute launcher path and CommonJS exports stable; the implementation, build and tests use TypeScript.
To build from source with Node.js 22.6 or newer, run `npm ci --prefix plugins/adobe-xd/mcp`
and then `npm run build --prefix plugins/adobe-xd/mcp`. The build checks TypeScript
and bundles the sidebar worker, MCP SDK, Zod and browser renderer into `dist`. The absolute
launcher can run with Node.js 22+ and the generated `dist` files alone.

Run the fixture tests with `npm test --prefix plugins/adobe-xd/mcp`. Set
`XD_MCP_BROWSER_TEST=1` to include opt-in synthetic headless Chrome/Edge
verification. It does not access a real Adobe share.

