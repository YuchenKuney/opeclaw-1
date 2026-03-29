---
summary: "SearXNG web search -- self-hosted meta-search engine with no API key required"
read_when:
  - You want a self-hosted web search provider
  - You want to use SearXNG for web_search
  - You need a privacy-focused search alternative
title: "SearXNG Search"
---

# SearXNG Search

OpenClaw supports [SearXNG](https://docs.searxng.org/) as a **self-hosted**
`web_search` provider. No API key or account is required -- just a running
SearXNG instance.

## Setup

<Steps>
  <Step title="Run a SearXNG instance">
    The quickest way to get started is Docker:

    ```bash
    docker run -d -p 8888:8080 searxng/searxng
    ```

  </Step>
  <Step title="Set the base URL">
    ```bash
    export SEARXNG_BASE_URL=http://localhost:8888
    ```

    Or configure it in `openclaw.json`:

    ```json5
    {
      plugins: {
        entries: {
          searxng: {
            config: {
              webSearch: {
                baseUrl: "http://localhost:8888",
              },
            },
          },
        },
      },
    }
    ```

  </Step>
  <Step title="Select the provider">
    ```bash
    openclaw configure --section web
    # Select "searxng" as the provider
    ```
  </Step>
</Steps>

## Config

```json5
{
  tools: {
    web: {
      search: {
        provider: "searxng",
      },
    },
  },
}
```

Optional plugin-level settings for categories and language:

```json5
{
  plugins: {
    entries: {
      searxng: {
        config: {
          webSearch: {
            baseUrl: "http://localhost:8888",
            categories: "general", // comma-separated: general, news, science, files, etc.
            language: "en", // language code for results
          },
        },
      },
    },
  },
}
```

## Tool parameters

| Parameter    | Description                                                    |
| ------------ | -------------------------------------------------------------- |
| `query`      | Search query (required)                                        |
| `count`      | Results to return (1-10, default: 5)                           |
| `categories` | Comma-separated categories (e.g. `general`, `news`, `science`) |
| `language`   | Language code for results (e.g. `en`, `de`, `fr`)              |

Categories and language can also be set in plugin config (see above) -- tool
parameters override config values per-query.

## Notes

- **Self-hosted** -- you control the instance, data stays on your network
- **No API key** -- authentication is not required (unless your instance is
  configured with one)
- **JSON API** -- uses SearXNG's native JSON output (`format=json`), not HTML
  scraping
- **Auto-detection order** -- SearXNG is checked at order 200, so any
  API-backed provider with a key takes priority
- **Meta-search** -- SearXNG aggregates results from multiple search engines
  (DuckDuckGo, Google, Bing, and more depending on your instance configuration)

<Tip>
  SearXNG is ideal for privacy-focused setups or environments where external
  API keys are not available. For production use without self-hosting, consider
  [Brave Search](/tools/brave-search) (free tier available).
</Tip>

## Related

- [Web Search overview](/tools/web) -- all providers and auto-detection
- [DuckDuckGo Search](/tools/duckduckgo-search) -- another key-free option
- [Brave Search](/tools/brave-search) -- structured results with free tier
