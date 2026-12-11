import { z } from "zod";

export const languageSchema = z.enum(["uk", "ru", "en"]).default("uk");
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD").refine((value) => {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return !value.startsWith("0000") && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}, "Invalid calendar date");
export const idArraySchema = z.array(z.number().int().positive()).min(1).max(50);

export const resolveDestinationInput = {
  query: z.string().trim().min(2).max(120),
  language: languageSchema,
};

export const findHotelInput = {
  name: z.string().trim().min(2).max(120).describe("The hotel name as the customer wrote it, without the city."),
  city_id: z.number().int().positive().describe("Resolved Hotels24 city ID where the hotel is."),
  language: languageSchema,
};

export const searchHotelsInput = {
  city_id: z.number().int().positive().describe("Resolved Hotels24 city ID. Resolve the customer's city before calling this tool."),
  check_in: dateSchema,
  check_out: dateSchema,
  guests: z.number().int().min(1).max(60),
  budget_min: z.number().nonnegative().optional(),
  budget_max: z.number().positive().optional().describe("Maximum customer budget in UAH. Omit only when the customer gave no budget: the tool then returns options in three price tiers."),
  budget_type: z.enum(["total", "per_night"]).default("total").describe("Whether budget_max applies to the entire stay or one night."),
  budget_currency: z.literal("UAH").default("UAH").describe("The legacy API returns UAH. Ask the customer to confirm a UAH budget; do not convert implicitly."),
  stars: z.array(z.number().int().min(1).max(5)).max(5).optional(),
  hotel_types: z.array(z.number().int().positive()).max(20).optional(),
  exclude_hostels: z.boolean().default(false),
  exclude_hotel_ids: z.array(z.number().int().positive()).max(50).default([]),
  proximity: z.object({
    type: z.enum(["railway", "bus", "airport", "subway", "beach", "downtown", "lift", "landmark", "map_point"]),
    max_distance_m: z.number().positive().max(100000).default(3000),
    name: z.string().trim().min(2).max(120).optional(),
    point: z.object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    }).optional(),
  }).optional(),
  customer_request: z.string().trim().min(2).max(500).optional(),
  pool_type: z.enum(["indoor", "outdoor", "either"]).optional(),
  preferences: z.array(z.string().trim().min(2).max(80)).max(15).default([]),
  language: languageSchema,
  limit: z.number().int().min(1).max(50).default(10),
};

export const getHotelDetailsInput = {
  hotel_ids: idArraySchema,
  language: languageSchema,
};

export const checkAvailabilityInput = {
  hotel_id: z.number().int().positive(),
  check_in: dateSchema,
  check_out: dateSchema,
  guests: z.number().int().min(1).max(60),
};

const destinationOutput = z.object({
  id: z.number().int(),
  type: z.enum(["hotel", "city", "region", "unknown"]),
  name: z.string(),
  cityId: z.number().int().optional(),
  regionId: z.number().int().optional(),
});

const roomOutput = z.object({
  minNights: z.number().int().positive().optional(),
  blockId: z.number().int(),
  tariffId: z.string().optional(),
  name: z.string().optional(),
  maxOccupancy: z.number().optional(),
  placesAvailable: z.number().optional(),
  priceBasis: z.enum(["bed", "room"]).optional(),
  pricedGuests: z.number().int().positive().optional(),
  quantity: z.number().int().positive().optional(),
  unitTotalPrice: z.number().positive().optional(),
  unitPricePerNight: z.number().positive().optional(),
  totalPrice: z.number().optional(),
  pricePerNight: z.number().optional(),
  currency: z.string(),
  facilities: z.array(z.string()),
});

const hotelDetailsOutput = z.object({
  hotelTypeId: z.number().int().positive().optional(),
  propertyType: z.string().optional(),
  isHostel: z.boolean().optional(),
  id: z.number().int(),
  name: z.string().optional(),
  cityId: z.number().int().optional(),
  city: z.string().optional(),
  address: z.string().optional(),
  description: z.string().optional(),
  shortDescription: z.string().optional(),
  stars: z.number().optional(),
  reviews: z.object({ score: z.number().min(0).max(10), count: z.number().int().positive() }).optional(),
  rating: z.number().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  facilities: z.array(z.string()),
  photos: z.array(z.string()),
  checkIn: z.string().optional(),
  checkOut: z.string().optional(),
  url: z.string().url().optional(),
  matchReasons: z.array(z.string()),
  poolTypes: z.array(z.enum(["indoor", "outdoor"])).optional(),
  locationMatch: z.object({ name: z.string(), distanceMeters: z.number().nonnegative(), type: z.string().optional() }).optional(),
  landmarks: z.array(z.object({ type: z.string(), name: z.string(), distanceMeters: z.number().nonnegative() })).optional(),
});

export const resolveDestinationOutput = {
  destinations: z.array(destinationOutput),
};

export const searchHotelsOutput = {
  currency: z.literal("UAH"),
  check_in: dateSchema,
  check_out: dateSchema,
  customer_request: z.string().nullable(),
  budget: z.object({
    min: z.number().nonnegative().optional(),
    max: z.number().positive().optional(),
    type: z.enum(["total", "per_night"]),
    currency: z.literal("UAH"),
  }),
  result_count: z.number().int().nonnegative(),
  suggestions: z.array(z.object({
    kind: z.enum(["increase_budget", "widen_radius"]),
    budget_needed: z.number().positive().optional(),
    distance_m: z.number().nonnegative().optional(),
    budget_type: z.enum(["total", "per_night"]).optional(),
  })).default([]),
  response_guidance: z.array(z.string()),
  hotels: z.array(hotelDetailsOutput.extend({
    priceBasis: z.enum(["bed", "room"]).optional(),
    pricedGuests: z.number().int().positive().optional(),
    quantity: z.number().int().positive().optional(),
    checkIn: dateSchema,
    checkOut: dateSchema,
    currency: z.string(),
    totalPrice: z.number().optional(),
    pricePerNight: z.number().optional(),
    availableRooms: z.number().int().nonnegative(),
    rooms: z.array(roomOutput),
    minimumStayNights: z.number().int().positive().optional(),
    missingPreferences: z.array(z.string()).optional(),
    matchScore: z.number().int().nonnegative(),
    rankScore: z.number().optional(),
    priceTier: z.enum(["economy", "mid", "comfort"]).optional(),
    descriptionMatches: z.array(z.string()).optional(),
  })),
};

export const hotelDetailsListOutput = {
  hotels: z.array(hotelDetailsOutput),
};

export const findHotelOutput = {
  hotelsInCity: z.number().int().nonnegative(),
  hotels: z.array(z.object({
    id: z.number().int(),
    name: z.string(),
    propertyType: z.string().optional(),
    cityId: z.number().int().optional(),
    city: z.string().optional(),
    address: z.string().optional(),
    stars: z.number().optional(),
    url: z.string().optional(),
  })),
};

export const availabilityOutput = {
  currency: z.literal("UAH"),
  hotels: z.array(z.object({
    hotelId: z.number().int(),
    minimumStayNights: z.number().int().positive().optional(),
    checkIn: z.string().optional(),
    checkOut: z.string().optional(),
    ratingConversion: z.number().optional(),
    rooms: z.array(roomOutput),
  })),
};
