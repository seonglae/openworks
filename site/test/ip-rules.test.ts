import { describe, expect, it } from "vitest";
import { ipMatcher, ipMatches, ipPrefix, ipToInt, isValidRule } from "../convex/ip.ts";
import { CRAWLER_NETWORKS } from "../convex/crawlers.ts";
describe("ipToInt", () => {
  it("packs the octets big-endian", () => {
    expect(ipToInt("0.0.0.0")).toBe(0);
    expect(ipToInt("0.0.0.1")).toBe(1);
    expect(ipToInt("0.0.1.0")).toBe(256);
    expect(ipToInt("255.255.255.255")).toBe(4294967295);
  });
  it("refuses anything that is not a dotted quad", () => {
    expect(ipToInt("36.213.4")).toBeUndefined();
    expect(ipToInt("256.0.0.1")).toBeUndefined();
    expect(ipToInt("2001:db8::1")).toBeUndefined();
    expect(ipToInt("")).toBeUndefined();
  });
});
describe("ipMatches", () => {
  it("matches an exact address", () => {
    expect(ipMatches("203.0.113.4", "203.0.113.4")).toBe(true);
    expect(ipMatches("203.0.113.5", "203.0.113.4")).toBe(false);
  });
  it("matches a CIDR block", () => {
    expect(ipMatches("36.138.0.1", "36.128.0.0/10")).toBe(true);
    expect(ipMatches("36.191.255.255", "36.128.0.0/10")).toBe(true);
    expect(ipMatches("36.192.0.0", "36.128.0.0/10")).toBe(false);
    expect(ipMatches("36.213.7.9", "36.192.0.0/10")).toBe(true);
  });
  it("does not sign-extend a wide mask", () => {
    // `0xffffffff << 24` is negative in JS, so /1 through /8 compare wrong
    // without the `>>> 0`. This is the whole reason cidrMatches has one.
    expect(ipMatches("36.0.0.1", "36.0.0.0/8")).toBe(true);
    expect(ipMatches("37.0.0.1", "36.0.0.0/8")).toBe(false);
    expect(ipMatches("200.1.2.3", "128.0.0.0/1")).toBe(true);
    expect(ipMatches("127.1.2.3", "128.0.0.0/1")).toBe(false);
  });
  it("treats /0 as everything and a silly width as nothing", () => {
    expect(ipMatches("8.8.8.8", "0.0.0.0/0")).toBe(true);
    expect(ipMatches("8.8.8.8", "8.8.8.8/33")).toBe(false);
  });
  it("matches a dotted prefix only on whole octets", () => {
    expect(ipMatches("36.213.4.5", "36.213.")).toBe(true);
    // Without the required trailing dot this would match, which is the trap:
    // `36.1` reading as `36.100.0.1` silently excludes a different network.
    expect(ipMatches("36.100.0.1", "36.1")).toBe(false);
    expect(ipMatches("36.100.0.1", "36.1.")).toBe(false);
    expect(ipMatches("36.1.0.1", "36.1.")).toBe(true);
  });
  it("ignores an empty rule or an empty address", () => {
    expect(ipMatches("36.213.4.5", "")).toBe(false);
    expect(ipMatches("", "36.213.")).toBe(false);
  });
});
describe("ipMatcher", () => {
  const matches = ipMatcher(["203.0.113.4", "36.128.0.0/10", "36.213."]);
  it("accepts the three rule kinds together", () => {
    expect(matches("203.0.113.4")).toBe(true);
    expect(matches("36.138.9.9")).toBe(true);
    expect(matches("36.213.1.1")).toBe(true);
  });
  it("leaves everything else alone", () => {
    expect(matches("8.8.8.8")).toBe(false);
    expect(matches(undefined)).toBe(false);
  });
  // IPv4 blocks are bisected over merged spans instead of tested one by one, so
  // this holds the two to the same answers, block edges and overlaps included.
  it("answers as the rule-by-rule test does", () => {
    const rules = [
      "36.128.0.0/10",
      "36.160.0.0/11",
      "36.213.",
      "200.1.2.77/24",
      "200.1.3.0/24",
      "0.0.0.0/32",
      "2a03:2880::/32",
    ];
    const combined = ipMatcher(rules);
    const edges = [
      "36.127.255.255",
      "36.128.0.0",
      "36.191.255.255",
      "36.192.0.0",
      "200.1.1.255",
      "200.1.2.0",
      "200.1.3.255",
    ];
    let seed = 7;
    const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % 256;
    const sampled = Array.from({ length: 3000 }, () => {
      let first = 200;
      if (random() % 2) {
        first = 36;
      }
      return `${first}.${random()}.${random()}.${random()}`;
    });
    for (const ip of [...edges, ...sampled, "0.0.0.0", "200.1.4.0"]) {
      expect(combined(ip)).toBe(rules.some((rule) => ipMatches(ip, rule)));
    }
  });
});
describe("ipPrefix", () => {
  it("groups IPv4 at /16, which is where a rotating fleet shows up", () => {
    expect(ipPrefix("36.138.4.5")).toBe("36.138.0.0/16");
    expect(ipPrefix("36.138.200.1")).toBe("36.138.0.0/16");
  });
  it("groups IPv6 at its first four groups", () => {
    expect(ipPrefix("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  });
  it("expands before cutting, so one network is not counted as several", () => {
    // These are three spellings of one address. Cutting the text at four
    // colon-separated groups put each in its own bucket, which is the opposite
    // of what the grouping is for.
    expect(ipPrefix("2a03:2880::1")).toBe("2a03:2880::/64");
    expect(ipPrefix("2a03:2880:0:0:0:0:0:1")).toBe("2a03:2880::/64");
    expect(ipPrefix("2A03:2880:0000:0000:0000:0000:0000:0001")).toBe("2a03:2880::/64");
  });
  it("passes through anything that is not an address", () => {
    expect(ipPrefix("not-an-ip")).toBe("not-an-ip");
  });
});
describe("IPv6 rules", () => {
  const meta = "2a03:2880:f800:0021:0:0:0:1";
  it("matches a CIDR block", () => {
    expect(ipMatches(meta, "2a03:2880::/32")).toBe(true);
    expect(ipMatches("2a04:2880::1", "2a03:2880::/32")).toBe(false);
    expect(ipMatches(meta, "2a03:2880:f800::/40")).toBe(true);
    expect(ipMatches(meta, "2a03:2880:f900::/40")).toBe(false);
  });
  it("masks inside a group, not just at group boundaries", () => {
    expect(ipMatches("2620:0:1c00::1", "2620:0:1c00::/40")).toBe(true);
    expect(ipMatches("2620:0:1d00::1", "2620:0:1c00::/40")).toBe(false);
    expect(ipMatches("8000::1", "8000::/1")).toBe(true);
    expect(ipMatches("7fff::1", "8000::/1")).toBe(false);
  });
  it("treats a compressed address ending in two colons as a literal", () => {
    expect(ipMatches("2001:db8:0:0:0:0:0:0", "2001:db8::")).toBe(true);
    expect(ipMatches("2001:db8::1", "2001:db8::")).toBe(false);
  });
  it("matches a group prefix", () => {
    expect(ipMatches(meta, "2a03:2880:")).toBe(true);
    expect(ipMatches("2a03:2881::1", "2a03:2880:")).toBe(false);
    expect(ipMatches(meta, "2a03:")).toBe(true);
  });
  it("compares an address rather than its spelling", () => {
    expect(ipMatches("2a03:2880:0:0:0:0:0:1", "2a03:2880::1")).toBe(true);
    expect(ipMatches("2A03:2880::1", "2a03:2880::1")).toBe(true);
    expect(ipMatches("2a03:2880::1%en0", "2a03:2880::1")).toBe(true);
  });
  it("keeps the two families apart", () => {
    expect(ipMatches("36.213.4.5", "2a03:2880::/32")).toBe(false);
    expect(ipMatches(meta, "36.0.0.0/8")).toBe(false);
    expect(ipMatches(meta, "36.213.")).toBe(false);
  });
  it("reads an IPv4-mapped address as the address it carries", () => {
    expect(ipMatches("::ffff:36.213.4.5", "::ffff:0:0/96")).toBe(true);
    expect(ipMatches("::ffff:36.213.4.5", "2a03:2880::/32")).toBe(false);
  });
  it("refuses a malformed address", () => {
    expect(ipMatches("2a03::2880::1", "2a03:2880::/32")).toBe(false);
    expect(ipMatches("1:2:3:4:5:6:7:8:9", "1:2::/32")).toBe(false);
    expect(ipMatches("2a03:xyz::1", "2a03::/16")).toBe(false);
  });
  it("works through ipMatcher, which used to shortcut it into a string set", () => {
    const matches = ipMatcher(["2a03:2880::/32", "2620:0:1c00:", "2001:db8::1"]);
    expect(matches(meta)).toBe(true);
    expect(matches("2620:0:1c00:abc::9")).toBe(true);
    expect(matches("2001:db8:0:0:0:0:0:1")).toBe(true);
    expect(matches("2400:cb00::1")).toBe(false);
  });
});
describe("isValidRule", () => {
  it("accepts every form the panel documents", () => {
    for (const rule of ["203.0.113.4", "36.128.0.0/10", "36.213.", "2a03:2880::/32", "2a03:2880:", "2a03:2880::1"]) {
      expect(isValidRule(rule)).toBe(true);
    }
  });
  it("refuses what would be stored and never fire", () => {
    for (const rule of [
      "",
      "  ",
      "36.213",
      "256.0.0.1",
      "36.0.0.0/33",
      "36.0.0.0/",
      "36.0.0.0.",
      "2001:db8::/",
      "2001::db8:",
      "2a03:2880::/129",
      "2a03:xyz::/32",
      "meta",
    ]) {
      expect(isValidRule(rule)).toBe(false);
    }
  });
});
describe("crawler networks", () => {
  const meta = CRAWLER_NETWORKS.find((network) => network.name === "Meta");
  it("is a list of rules that can actually match", () => {
    for (const network of CRAWLER_NETWORKS) {
      for (const rule of network.rules) {
        expect(isValidRule(rule)).toBe(true);
      }
    }
  });
  it("matches IPv4 and IPv6 crawler ranges", () => {
    const matches = ipMatcher(meta?.rules ?? []);
    expect(matches("157.240.1.2")).toBe(true);
    expect(matches("173.252.79.4")).toBe(true);
    expect(matches("2a03:2880:f800:21::1")).toBe(true);
    // A reader is not a crawler.
    expect(matches("192.0.2.1")).toBe(false);
  });
  /**
   * The first list was built from what AS32934 announces, so it held the
   * announced prefix where Meta is allocated something wider, and missed the
   * ranges allocated but announced only as more-specifics. Each of these was
   * let through by that list.
   */
  it("covers the allocation, not just the announced prefix", () => {
    const matches = ipMatcher(meta?.rules ?? []);
    expect(matches("2a03:2887:ff2c::1")).toBe(true); // 2a03:2880::/29, outside the old /32
    expect(matches("2803:6081::1")).toBe(true); // 2803:6080::/29, outside the old /32
    expect(matches("2a03:83e0::1")).toBe(true); // Meta Israel, absent entirely
    expect(matches("57.144.1.1")).toBe(true); // FB-BLOCK 57.141-57.149, absent entirely
    expect(matches("163.70.200.1")).toBe(true); // FB-BLOCK, absent entirely
    expect(matches("163.77.140.1")).toBe(true);
    // Still bounded: the neighbours of each block are not Meta.
    expect(matches("57.140.255.255")).toBe(false);
    expect(matches("57.150.0.0")).toBe(false);
    expect(matches("163.70.127.255")).toBe(false);
    expect(matches("2a03:2888::1")).toBe(false);
  });
  it("covers the shipped cloud networks and leaves unrelated addresses alone", () => {
    const matches = ipMatcher(CRAWLER_NETWORKS.flatMap((network) => network.rules));
    for (const address of ["43.166.0.1", "43.119.100.1", "13.251.0.1", "207.32.216.1"]) {
      expect(matches(address)).toBe(true);
    }
    for (const address of ["192.0.2.1", "18.10.1.1", "2001:db8::1"]) {
      expect(matches(address)).toBe(false);
    }
  });
});
