export type FareProductCategory = 'TOKEN' | 'QR' | 'SMART_CARD' | 'GROUP' | 'DAY_PASS' | 'OTHER'

export type FareCalculationType =
  'STATION_TO_STATION' | 'DISCOUNTED_BASE_FARE' | 'FIXED_PRICE' | 'GROUP_PRICING'

export type FareVersionStatus =
  'DRAFT' | 'PENDING_VERIFICATION' | 'APPROVED' | 'SCHEDULED' | 'ACTIVE' | 'SUPERSEDED' | 'REJECTED'

export type FarePublishingStatus =
  | 'AUTO_PUBLISHED'
  | 'APPROVED_PUBLISHED'
  | 'SCHEDULED'
  | 'PENDING_APPROVAL'
  | 'REJECTED'
  | 'ROLLED_BACK'

export type FareAuditVersionRecord = {
  id: string
  version: string
  source: string
  sourceUrl: string
  sourceChecksum?: string
  gtfsFeedVersion?: string
  retrievedAt: string
  verifiedAt?: string
  publishedAt?: string
  effectiveFrom: string
  effectiveTo?: string | null
  previousVersionId?: string | null
  changeSummary?: string
  publishingStatus: FarePublishingStatus | string
  configChecksum?: string
}

export type FareCatalogMetadata = {
  schema: number
  activeVersionId: string
  scheduledVersionId?: string | null
  lastCheckedAt?: string
  lastGtfsSyncAt?: string | null
  lastBmrclCheckAt?: string | null
  lastDecision?: string
  pendingApprovalCount?: number
  versions: FareAuditVersionRecord[]
}

export type FareOffPeakWindow = {
  startSec: number
  endSec: number
  label: string
}

export type FareProduct = {
  id: string
  code: string
  name: string
  category: FareProductCategory
  calculationType: FareCalculationType
  description?: string
  isActive: boolean
  effectiveFrom: string
  effectiveTo?: string
}

export type FareRule = {
  id: string
  fareVersionId?: string
  fareProductId: string
  originStationId?: string
  destinationStationId?: string
  originZoneId?: string
  destinationZoneId?: string
  useGtfsBaseFare?: boolean
  baseFare?: number
  discountPercentage?: number
  peakDiscountPercentage?: number
  offPeakDiscountPercentage?: number
  holidayDiscountPercentage?: number
  offPeakWindows?: FareOffPeakWindow[]
  nationalHolidays?: string[]
  roundingStep?: number
  minimumPassengers?: number
  maximumPassengers?: number
  passCode?: string
  passName?: string
  validityPeriod?: string
  eligibility?: string
  conditions?: Record<string, unknown>
  effectiveFrom: string
  effectiveTo?: string
}

export type FareVersion = {
  id: string
  version: string
  source: string
  sourceUrl: string
  gtfsFeedVersion?: string
  retrievedAt: string
  verifiedAt?: string
  effectiveFrom: string
  effectiveTo?: string
  staleAfterDays?: number
  status: FareVersionStatus
  changeSummary?: string
}

export type GtfsFareAttribute = {
  id: string
  price: number
  currency: string
  paymentMethod: number
  transfers: string
  agencyId: string
}

export type GtfsFaresSnapshot = {
  schema: number
  builtAt: string
  source: string
  sourceSha256: string
  feedVersion?: string
  attributes: Record<string, GtfsFareAttribute>
  rulesMatrix: Record<string, Record<string, string>>
  ruleCount: number
}

export type MetroFareCatalog = {
  schema: number
  activeVersionId: string
  versions: FareVersion[]
  products: FareProduct[]
  rules: FareRule[]
  officialBaseFareOverrides?: Record<string, Record<string, number>>
}

export type DayPassOption = {
  ruleId: string
  passCode: string
  passName: string
  price: number
  currency: 'INR'
  validityPeriod: string
  eligibility: string
  refundableDepositInr?: number
  effectiveFrom: string
  effectiveTo?: string
}

export type FareCalculationResult = {
  status: 'ok' | 'ineligible' | 'unavailable'
  originStationId: string
  destinationStationId: string
  productCode: string
  productCategory: FareProductCategory
  productName: string
  baseFare: number
  discountPercentage: number
  discountAmount: number
  finalFare: number
  perPassengerFare?: number
  passengerCount?: number
  currency: 'INR'
  fareVersionId: string
  fareVersion: string
  source: string
  sourceUrl: string
  effectiveFrom: string
  lastVerifiedAt: string
  isEstimated: boolean
  isStale: boolean
  staleReason?: string
  hasSourceConflict: boolean
  conflictNote?: string
  discountLabel?: string
  conditions: string[]
  dayPassOptions?: DayPassOption[]
  unavailableReason?: string
  calculatedAt: string
}
