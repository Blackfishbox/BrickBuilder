/**
 * Public connection-engine entry point.
 *
 * Keep consumers on this module so existing imports and test spies continue
 * to observe the same exported functions while implementation stays split by
 * responsibility.
 */
export {
  MAGNET_CAPTURE_STUDS,
  MAGNET_RELEASE_STUDS,
  CONNECTION_PREVIEW_STUDS,
} from "./engine-spatial";

export {
  activeConnections,
  diagnosticMatingRegions,
  diagnoseConnectionPair,
  hasUsableConnections,
  nearMissMovements,
  previewConnections,
} from "./engine-contacts";

export { activeNativeBrickConnections } from "./engine-native";

export {
  carryPreviousConnections,
  hasPreviousConnectionNear,
  rememberExistingConnection,
  restoreExistingConnection,
} from "./engine-history";

export { snapConnection } from "./engine-snap";

export {
  constructionTransform,
  magneticConstructionTransform,
  settledDragPosition,
  type MagneticLatch,
} from "./engine-construction";

export {
  snapFlexEndpoint,
  type FlexEndpointSnap,
  type FlexSnapPointer,
} from "./engine-flex";
