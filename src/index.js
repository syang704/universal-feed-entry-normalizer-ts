// Public entry point for universal-feed-entry-normalizer-ts.
// Re-exports the normalizer API from core.js so consumers only import one path.
export {
  normalizeEntry,
  normalizeFeed,
  FeedParseError,
  ENTRY_FIELDS,
} from './core.js';
