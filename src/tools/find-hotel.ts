import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { mapHotelDetails, matchHotelsByName } from "../mappers/index.js";
import { findHotelInput, findHotelOutput } from "../schemas/hotel.schemas.js";
import { runTool } from "./tool.helpers.js";
import type { ToolDependencies } from "./tool.types.js";

export function registerFindHotel(server: McpServer, { client, hotelPublicBaseUrl }: ToolDependencies): void {
  server.registerTool("find_hotel_by_name", {
    title: "Find a hotel by name",
    description: "Find a Hotels24 hotel by the name the customer used, inside an already resolved city. resolve_destination returns cities only, so this is the only way to get a hotel ID from its name. Returns up to five matches; ask the customer which one when several are plausible.",
    inputSchema: findHotelInput,
    outputSchema: findHotelOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ name, city_id, language }) => runTool(async () => {
    const { total, matches } = matchHotelsByName(await client.getCityHotels(city_id, language), name, language);
    const links = new Map(matches.flatMap(match => {
      const [details] = mapHotelDetails([match.record], language, hotelPublicBaseUrl);
      return details ? [[match.id, details.url] as const] : [];
    }));
    return {
      hotelsInCity: total,
      hotels: matches.map(({ record: _record, ...hotel }) => ({ ...hotel, url: links.get(hotel.id) })),
    };
  }));
}
