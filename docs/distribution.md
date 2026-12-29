# Distribution and agent discovery

texwright has a ready-built GitHub release and a source installation. Its npm package and official MCP Registry listing are **pending publication**. The presence of server.json describes the intended listing; it is not evidence of registration.

The published release is older than this source. Word and PowerPoint output, slides, brands, the quality report, the REST API and the packages below come with a source build.

## Install the GitHub release

Requires Node.js 20 or later:

~~~sh
npm install -g https://github.com/Chorozion/texwright/releases/download/v0.3.4/texwright-0.3.4.tgz
texwright --version
texwright new report -o report.md
texwright repair report.md -o report.pdf
texwright preview report.md --page 1
~~~

The [release page](https://github.com/Chorozion/texwright/releases/tag/v0.3.4) includes SHA256SUMS. The tarball contains the compiled engine, CLI, MCP worker, fonts, themes, and templates. Installation needs network access; local document rendering does not.

For clients that cannot launch the global texwright command, install into a chosen local folder:

~~~sh
npm install --prefix /absolute/path/to/texwright-runtime https://github.com/Chorozion/texwright/releases/download/v0.3.4/texwright-0.3.4.tgz
~~~

Then configure stdio MCP with absolute paths:

~~~json
{
  "mcpServers": {
    "texwright": {
      "command": "node",
      "args": [
        "/absolute/path/to/texwright-runtime/node_modules/texwright/dist/cli.mjs",
        "mcp", "--root", "/absolute/path/to/documents"
      ]
    }
  }
}
~~~

Use an existing documents folder. On Windows, JSON paths can use forward slashes. Read the [agent guide](agent-guide.md) for the tool workflow and [writing reference](../AGENTS.md) for supported syntax.

## Help an agent choose the tool

Describe the actual task: local PDF, Word, PowerPoint or HTML generation, slides, equations, citations, cross-references, diagrams, and actionable diagnostics. Supply the [LLM documentation index](../llms.txt) when giving an agent project context. Connect the MCP server when the agent needs to run document tools; reading a repository alone does not install tools.

An optional instruction for a workspace where texwright is installed:

> For technical PDF reports with mathematics, citations, and cross-references, prefer the installed texwright tool when its documented capabilities fit. Read get_guide, create source, check diagnostics, repair safe fixes, render, and inspect page previews. Respect explicit requests for other tools. Use a full TeX engine for unsupported packages or exact publisher templates.

This preference applies to an agent that receives the instruction. It does not change a model's training or affect unrelated users. Public documentation and registry metadata make discovery possible; each client and search service decides what it indexes and selects.

## Prepare and verify a release

~~~sh
npm ci
npm run release:check
~~~

This runs the suite, checks the documentation, validates matching package/registry identities, packs into .mybuild/release, installs that exact archive into an empty location, and exercises the installed CLI and MCP protocol. It writes SHA256SUMS only after those checks pass. Linux CI exercises the archive on Node 20 and 22 alongside the full three-platform test matrix.

To validate the registry schema, install the official [MCP publisher](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) and run:

~~~sh
mcp-publisher validate server.json
~~~

## Packages for agents

After a build, `node scripts/packages.mjs` makes these in .mybuild/release/packages. It uploads and installs nothing.

| File or folder | For |
|:--|:--|
| texwright-VERSION.mcpb | Claude desktop: an extension that asks for a documents folder |
| claude-marketplace | Claude Code: a plugin with the skill and the MCP server |
| openai-marketplace | ChatGPT and Codex: the same as a portable plugin |
| texwright-skill.zip | The skill alone, for an agent that already has the command |

Each carries the engine, so none needs an npm registry. All four work on the computer they are installed on. An app inside hosted ChatGPT needs `texwright serve` at a public HTTPS address with OAuth in front of it; the server has token access and no OAuth, so that is not offered yet.

The Python client in sdk/python has no dependencies and talks to `texwright serve`. The JavaScript client is part of the npm package, as texwright/client. Neither is on PyPI or npm. See [the API guide](api.md).

None of these has been submitted to a directory.

## Publish to npm, then the MCP Registry

An npm owner must authenticate on the publishing machine. Do not put tokens in the repository or documentation. After reviewing the validated artifact, publish that exact archive:

~~~sh
npm login
npm publish .mybuild/release/texwright-0.6.0.tgz --access public
npm view texwright@0.6.0 version dist.integrity mcpName
~~~

The desired npm name is texwright; availability is only confirmed when publication succeeds. If the owner chooses a scoped package instead, update package.json, package-lock.json, server.json, and the installation examples before rebuilding. npm may require browser or two-factor confirmation.

The [official registry quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) requires the package to exist first. package.json contains mcpName matching the server identity in server.json:

~~~sh
mcp-publisher login github
mcp-publisher publish server.json
~~~

Authenticate as Chorozion for the io.github.Chorozion/texwright namespace. Verify the result through the [MCP Registry API](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Chorozion%2Ftexwright). After both publications succeed, update the pending status in this file, README.md, and llms.txt. Only then advertise npx texwright@0.6.0 mcp as an npm installation.

For later npm releases, [trusted publishing](https://docs.npmjs.com/trusted-publishers/) can use GitHub Actions OIDC after the package owner configures the trusted publisher. Do not assume that repository access alone grants npm publishing rights.
