# Distribution and agent discovery

texwright is on npm as [texwright](https://www.npmjs.com/package/texwright). [Its page](https://sophiaxt.com/texwright) has a ready-built package to download, and it can be built from source. server.json describes the MCP Registry entry, io.github.Chorozion/texwright; the [registry API](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Chorozion%2Ftexwright) shows whether a version is listed.

## Install the ready-built package

Requires Node.js 20 or later:

~~~sh
npm install -g texwright
texwright --version
texwright new report -o report.md
texwright repair report.md -o report.pdf
texwright preview report.md --page 1
~~~

The same command accepts the package on our site: `npm install -g https://sophiaxt.com/texwright/texwright-latest.tgz`. [release.json](https://sophiaxt.com/texwright/release.json) has the version, sizes and SHA-256 hashes of the files there. The package contains the compiled engine, CLI, MCP worker, fonts, themes, and templates. Installation needs network access; local document rendering does not.

For clients that cannot launch the global texwright command, install into a chosen local folder:

~~~sh
npm install --prefix /absolute/path/to/texwright-runtime texwright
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

The Python client in sdk/python has no dependencies and talks to `texwright serve`. It is not on PyPI. The JavaScript client is part of the npm package, as texwright/client. See [the API guide](api.md).

The Claude Code plugin is public at [Chorozion/texwright-plugin](https://github.com/Chorozion/texwright-plugin); its README has the install line. None of these has been submitted to a directory.

## Publish to npm, then the MCP Registry

An npm owner must authenticate on the publishing machine. Do not put tokens in the repository or documentation. After reviewing the validated artifact, publish that exact archive:

~~~sh
npm login
npm publish .mybuild/release/texwright-0.6.2.tgz --access public
npm view texwright@0.6.2 version dist.integrity mcpName
~~~

npm may require browser or two-factor confirmation. A published version cannot be replaced, so raise the version for any later change.

The [official registry quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) requires the package to exist first. package.json contains mcpName matching the server identity in server.json:

~~~sh
mcp-publisher login github
mcp-publisher publish server.json
~~~

Authenticate as Chorozion for the io.github.Chorozion/texwright namespace. Verify the result through the [MCP Registry API](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Chorozion%2Ftexwright).

For later npm releases, [trusted publishing](https://docs.npmjs.com/trusted-publishers/) can use GitHub Actions OIDC after the package owner configures the trusted publisher. Do not assume that repository access alone grants npm publishing rights.
