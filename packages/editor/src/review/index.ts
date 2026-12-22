// SPDX-License-Identifier: MIT
/**
 * The review layer: comments and suggested changes in the live preview.
 * Everything the layer exports is exported from here.
 */
export { reviewHostFacet, type CommentTagInfo, type ReviewHost, type ThreadActivation } from "./host.js";
export { refreshCommentOwnership, reviewLayer, setCommentTags, setCommentsVisibility, setSuggesting, type ReviewLayerOptions } from "./reviewLayer.js";
export {
  ANCHOR_FLASH_DURATION_MS,
  activeAnchorField,
  anchorFlashField,
  anchorScanField,
  anchorSegmentsIn,
  commentAnchorAnnotation,
  commentAnchorDecorationsExtension,
  commentAnchorDisplayExtension,
  commentOwnershipFacet,
  commentsVisibilityFacet,
  firstSegmentFor,
  flashAnchor,
  markerAtomicRanges,
  markerPairFilter,
  pairPreservingChanges,
  scrollToAnchor,
  segmentAt,
  setActiveAnchor,
  setAnchorFlash,
  suggestBypass,
  type AnchorVisibility,
  type CommentAnchorOptions,
  type PairFilterOptions,
} from "./commentAnchorDecorations.js";
export {
  commentInsertAt,
  commentWrapChange,
  isCommentRefusal,
  locateReadingSelection,
  reanchorInsertAt,
  reanchorWrapChange,
  safeAnchorRange,
  splitsAnchorPair,
  type CommentInsert,
  type CommentRefusal,
  type ReadingSelectionInfo,
  type SourceSpan,
} from "./commentInsert.js";
export {
  computeSuggestRewrite,
  suggestModeExtension,
  suggestingFacet,
  suggestionRefused,
  suggestionTokenMinted,
  type SuggestModeOptions,
  type SuggestOutcome,
  type SuggestRewrite,
  type SuggestionRefusal,
} from "./suggestMode.js";
export { TagMarker, commentTagMarkers, commentTagsFacet, commentTagsLayer } from "./commentTagsLayer.js";
export {
  BULK_NOT_READY_MESSAGE,
  BULK_NOT_WRITABLE_MESSAGE,
  BULK_UNKNOWN_MESSAGE,
  MAX_BULK_ACCEPT_RECORDS,
  applyBulkAccept,
  bulkDecisionsExtension,
  bulkDecisionsField,
  hasBulkAcceptRecord,
  revertBulkAccept,
  type BulkDecisionOptions,
} from "./bulkDecisions.js";
export { acceptSuggestion, markerDecisionChanges, rejectSuggestion, removeAnchor, type MarkerDecision } from "./decisions.js";
export { changeBetween, type TextChange } from "./textChange.js";
export { COMMENT_ICON, appendCommentItem, commentMenuItem, commentRowAvailable } from "./commentMenuItem.js";
export { insertComment, reanchorComment, type InsertedComment } from "./commands.js";
