# universal-feed-entry-normalizer-ts

Parses raw RSS and Atom XML entries and returns a single normalized object shape with the same fields regardless of which format the feed used.

```js
import { normalizeEntry, normalizeFeed } from 'universal-feed-entry-normalizer-ts'

const entry = normalizeEntry(`
  <entry xmlns="http://www.w3.org/2005/Atom">
    <id>tag:example.org,2024:1</id>
    <title>Hello</title>
    <link rel="alternate" href="https://example.org/posts/1"/>
    <published>2024-01-02T03:04:05Z</published>
    <author><name>Ada Lovelace</name></author>
  </entry>`)

// entry.id        -> 'tag:example.org,2024:1'
// entry.title     -> 'Hello'
// entry.link      -> 'https://example.org/posts/1'
// entry.published -> '2024-01-02T03:04:05.000Z'
// entry.authors   -> ['Ada Lovelace']

const feed = normalizeFeed('<rss version="2.0"><channel><item><title>One</title></item></channel></rss>')
// feed.type       -> 'rss'
// feed.entries    -> [ { ...normalized entry... } ]
```

## Exports

- `normalizeEntry(xml)` — parses a single `<entry>` or `<item>` element and returns one normalized entry object.
- `normalizeFeed(xml)` — parses a whole `<feed>` or `<rss>` document and returns `{ type, entries }`.
- `FeedParseError` — thrown for XML that is not well-formed; carries a `position` property.
- `ENTRY_FIELDS` — the list of field names present on every normalized entry.

Every normalized entry has exactly these fields: `id`, `title`, `link`, `summary`, `content`, `published`, `updated`, `authors`, `categories`. Absent values are `null` (or `[]` for the two array fields), never `undefined`. `published` and `updated` are ISO-8601 strings.

## Why this exists

Feeds are parsed at the edges of systems, where a missing field should not crash the whole pipeline. The usual approach is to hand raw XML to a general-purpose parser and then write a pile of `if` branches at every call site to cope with RSS and Atom differences. This library collapses that branching into one place and guarantees a stable shape, so downstream code can read `entry.link` without caring whether the source was `<link>url</link>` or `<link href="url"/>`.

The trade-off is that we implement a small XML scanner instead of depending on a full parser. That keeps the package at zero dependencies and makes behaviour deterministic, but it means we only handle the subset of XML that real feeds use: elements, attributes, CDATA, comments, the XML declaration, and the five predefined entities plus numeric character references. DTDs, custom entity declarations, and processing instructions that carry data are not supported. If you feed the library a document using those, you will get a `FeedParseError` or undeclared entities left verbatim in the text.

## The awkward edge

Atom `<link>` elements are typed by `rel`. A feed frequently has several links per entry — `self`, `alternate`, `enclosure`. This library picks the `alternate` link, and only falls back to the first link it finds when no `alternate` is present. If your feed marks its canonical link with a different `rel`, you will get the wrong URL. We chose one rule and test it, rather than trying to guess intent from ordering.

Dates are another edge. An unparseable date becomes `null` instead of throwing, because one broken timestamp in a feed should not discard the whole entry. If you need to know that a date was present but malformed, check for `null` and inspect the raw XML yourself.

## Design notes

The window stores values eagerly rather than keeping running aggregates. Running
sums drift with floating point over long streams, and recomputing from a small
buffer is cheap enough that the drift is not worth the speed.

## Limitations

Values are coerced to floats, so very large integers lose precision. If you need
exact integer aggregates over a window, this is the wrong tool.

## Contributing

Issues and pull requests are welcome. Please keep the dependency list empty —
that constraint is the point of the project, not an oversight.

