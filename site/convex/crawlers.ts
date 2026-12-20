// Cloud and crawler networks can produce realistic scroll and dwell data.
// Keep this list separate from owner rules so exclusions can be switched
// off at read time, including for readers using a VPN on these networks.
import { GENERATED_NETWORKS } from "./crawlerRanges";

export interface CrawlerNetwork {
  name: string;
  rules: string[];
}

export const CRAWLER_NETWORKS: CrawlerNetwork[] = [
  {
    name: "Meta",
    rules: [
      "31.13.24.0/21",
      "31.13.64.0/18",
      "45.64.40.0/22",
      "57.141.0.0/16",
      "57.142.0.0/15",
      "57.144.0.0/14",
      "57.148.0.0/15",
      "66.220.144.0/20",
      "69.63.176.0/20",
      "69.171.224.0/19",
      "74.119.76.0/22",
      "102.132.96.0/20",
      "103.4.96.0/22",
      "129.134.0.0/16",
      "157.240.0.0/16",
      "163.70.128.0/17",
      "163.77.128.0/17",
      "173.252.64.0/18",
      "179.60.192.0/22",
      "185.60.216.0/22",
      "185.89.216.0/22",
      "204.15.20.0/22",
      "2401:db00::/32",
      "2620:0:1c00::/40",
      "2803:6080::/29",
      "2a03:2880::/29",
      "2a03:83e0::/29",
    ],
  },
  ...GENERATED_NETWORKS,
];

export const CRAWLER_RULES: string[] = CRAWLER_NETWORKS.flatMap((network) => network.rules);
