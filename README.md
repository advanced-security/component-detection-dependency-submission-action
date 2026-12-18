# Component detection dependency submission action

This GitHub Action runs the [microsoft/component-detection](https://github.com/microsoft/component-detection) library to automate dependency extraction at build time. It uses a combination of static and dynamic scanning to build a dependency tree and then uploads that to GitHub's dependency graph via the dependency submission API. This gives you more accurate Dependabot alerts, and support for a bunch of additional ecosystems.

The action downloads the latest Component Detection release by default, or an executable from `component-detection-url` when configured, retrying acquisition failures twice (three attempts total), with 1-second and 2-second delays. Failed attempts are logged, including HTTP status codes for unsuccessful downloads. If acquisition still fails, the action fails without running the detector or submitting a dependency snapshot.

### Example workflows

```yaml

name: Component Detection

on:
  workflow_dispatch:
  push:

permissions:
  id-token: write
  contents: write

jobs:
  dependency-submission:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - name: Component detection
        uses: advanced-security/component-detection-dependency-submission-action@v0.2.1
```

Additional `Experimental` and `DefaultOff`  detectors:
- For a list of experimental and default-off detectors that require explicit enablement, see the [Detectors README](https://github.com/microsoft/component-detection/blob/main/docs/detectors/README.md). See [enable-default-off.md](https://github.com/microsoft/component-detection/blob/main/docs/enable-default-off.md) for more details.

```yaml
name: Component Detection

on:
  workflow_dispatch:
  push:

permissions:
  id-token: write
  contents: write

jobs:
  dependency-submission:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - name: Component detection
        uses: advanced-security/component-detection-dependency-submission-action@v0.2.1
        with:
          # Experimental detectors: Poetry, UvLock, NpmLockfile3, Ivy
          # Default-off detectors: ConanLock, CondaLock, Dockerfile, Pip, SimplePip, Spdx22, Swift
          detectorArgs: Poetry=EnableIfDefaultOff,UvLock=EnableIfDefaultOff,NpmLockfile3=EnableIfDefaultOff,Ivy=EnableIfDefaultOff,ConanLock=EnableIfDefaultOff,CondaLock=EnableIfDefaultOff,Dockerfile=EnableIfDefaultOff,Pip=EnableIfDefaultOff,SimplePip=EnableIfDefaultOff,Spdx22=EnableIfDefaultOff,Swift=EnableIfDefaultOff
```

### Configuration options

| Parameter | Description | Example |
| --- | --- | --- |
filePath | The path to the directory containing the environment files to upload. Defaults to Actions working directory. | `'.'`
component-detection-url | Direct HTTP(S) URL of the Component Detection executable. Skips GitHub release lookup, enabling release mirrors, artifact repositories, and version pinning. Must match the runner platform. | `https://mirror.example.com/microsoft/component-detection/releases/download/v9.1.1/component-detection-linux-x64`
component-detection-headers | Optional HTTP headers as a JSON object with string values. Requires `component-detection-url`. Store credentials in Actions secrets. | `${{ secrets.COMPONENT_DETECTION_HEADERS }}`
fail-on-empty | Fail before submitting if the scan found no resolved dependencies, even when it found an empty manifest. Defaults to `false`; set to `true` only when the scanned project is expected to have external dependencies. | `'true'`
directoryExclusionList | Filters out specific directories following a minimatch pattern. | `test`
detectorArgs | Comma separated list of properties that can affect the detectors execution, like EnableIfDefaultOff that allows a specific detector that is `Experimental` or `DefaultOff` to run, the format for this property is DetectorId=EnableIfDefaultOff, for example Pip=EnableIfDefaultOff. | `Pip=EnableIfDefaultOff`
dockerImagesToScan |Comma separated list of docker image names or hashes to execute container scanning on |  ubuntu:16.04,56bab49eef2ef07505f6a1b0d5bd3a601dfc3c76ad4460f24c91d6fa298369ab |
detectorsFilter | A comma separated list with the identifiers of the specific detectors to be used. | `Pip, RustCrateDetector`
detectorsCategories | A comma separated list with the categories of components that are going to be scanned. The detectors that are going to run are the ones that belongs to the categories. | `NuGet,Npm`
correlator | An optional identifier to distinguish between multiple dependency snapshots of the same type. Defaults to the [job_id](https://docs.github.com/en/actions/using-workflows/workflow-syntax-for-github-actions#jobsjob_id) of the current job | `csharp-backend`

For more information: https://github.com/microsoft/component-detection

### Restricted-network runners and release mirrors

By default, acquiring the scanner requires access to both `api.github.com` (release discovery) and GitHub release asset downloads. A GitHub web/release proxy does not necessarily proxy the GitHub API.

Set `component-detection-url` to a direct executable URL to bypass release discovery entirely. For example, with an anonymous artifact proxy whose upstream is `https://github.com/`:

```yaml
- name: Component detection
  uses: advanced-security/component-detection-dependency-submission-action@v0.2.1
  with:
    component-detection-url: https://mirror.example.com/repository/github/microsoft/component-detection/releases/download/v9.1.1/component-detection-linux-x64
```

Replace the mirror URL and release tag with your approved source and version. Use `component-detection-win-x64.exe` for Windows x64 runners. A GitHub-compatible mirror may also support `releases/latest/download/<asset-name>`, but a pinned release URL is more reproducible and avoids relying on the mirror's caching of the mutable `latest` route.

The configured URL is used as-is; the action does not append paths, contact the GitHub releases API, or fall back to public downloads if it fails. The action's GitHub token is not sent to this URL. Only configure trusted sources: the downloaded file is executed on the runner. Existing `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` environment settings still apply, and TLS verification remains enabled.

For authenticated downloads, set `component-detection-headers` to a JSON object containing any headers required by your artifact repository, not just `Authorization`. For example, store `{"X-API-Key":"your-key","X-Tenant":"your-tenant"}` as an Actions secret:

```yaml
with:
  component-detection-url: https://mirror.example.com/tools/component-detection-linux-x64
  component-detection-headers: ${{ secrets.COMPONENT_DETECTION_HEADERS }}
```

Header values are masked in action logs. Headers apply only to the custom executable download, never to GitHub API calls. Same-origin redirects retain the headers; cross-origin redirects (including a change of scheme or port) fail rather than risk forwarding credentials. If your artifact repository redirects to another origin, configure its final download URL and the headers appropriate for that origin instead. Use HTTPS for authenticated downloads.

This setting only changes scanner acquisition. The runner must still be able to reach your GitHub instance's dependency submission API. Any package registries or other services needed by enabled detectors must be configured separately through their ecosystem settings. It does not configure how the runner obtains this action or other workflow actions.

# License
This project is licensed under the terms of the MIT open source license. Please refer to [MIT](LICENSE.md) for the full terms.
