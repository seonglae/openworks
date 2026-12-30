import { expect, it } from "vitest";
import { pictureAddress, storyPictures, webAddress } from "../lib/storyPictures";

const base = new URL("https://journal.test/news/issue?day=1#photos");
const pictures = (html: string) => storyPictures(html, base).pictures;

it("prioritizes informative captions and preserves spaces, signed queries and nested TeX", () => {
  const html =
    '<img src="/other"><article><img src="/plot-300x200.png"><img src="first.jpg">' +
    '<figure><img src="/figure.png"></figure>' +
    '<figure><figure><img src="../plot.png"><figcaption>(a)</figcaption></figure>' +
    '<figure><img src="/other-panel"><figcaption>(b)</figcaption></figure>' +
    '<figcaption>Growth <em>above</em> <math alttext="x&lt;3"><mi>x</mi></math>. Photo credit: Lab</figcaption></figure>' +
    '<img data-src="//cdn.test/June report.jpg?a=1&amp;s=2" alt="Costs fell in June.">' +
    '<img src="night" alt="Costs fell in June."></article>';
  expect(pictures(html)).toEqual([
    { url: "https://journal.test/plot.png", caption: "Growth above $x<3$." },
    { url: "https://cdn.test/June%20report.jpg?a=1&s=2", caption: "Costs fell in June." },
    { url: "https://journal.test/figure.png" },
    { url: "https://journal.test/news/first.jpg" },
  ]);
  expect(pictureAddress("http://cdn.test/whole name.png?part=%20")).toBe("https://cdn.test/whole%20name.png?part=%20");
});

it("uses the largest light source, not a thumbnail, duplicate size or linked teaser", () => {
  const html =
    '<main><picture><source media="(prefers-color-scheme: dark)" srcset="/black 2200w">' +
    '<source srcset="/crop/w_800,h_550/map 800w,/crop/w_900,h_600/map 900w"><img src="small" srcset="plot 480w"></picture>' +
    '<img srcset="/a.png 1x, /b.png 2x"><img src="/a?id=1&w=420"><img src="/a?id=1&width=720"><img src="/a?id=2">' +
    '<a href="/related"><img src="/ad"></a><a href="/other.png"><img src="/map"></a>' +
    '<figure><a href="/interactive"><img src="/map2"></a><figcaption>All regions</figcaption></figure></main>';
  expect(pictures(html).map((p) => p.url.slice(base.origin.length))).toEqual([
    "/map2",
    "/crop/w_900,h_600/map",
    "/b.png",
    "/a?id=1&w=420",
    "/a?id=2",
    "/map",
  ]);
});

it("ignores site furniture, badges, credits and preview cards without suppressing charts", () => {
  const html =
    '<script><img src="/x"></script><!-- <img src="/hidden"> --><aside><img src="/bad"></aside>' +
    '<img src="plot.svg"><img src="/avatar.jpg"><img src="/logo.png"><img class="profile" src="/someone">' +
    '<img src="/card" alt="News: Cover"><img src="/author.png"><img src="/z" style="width: 80px">' +
    '<img src="/a" alt="Illustration by Someone"><img src="/market-share.png"><img src="/pixel-10.png">' +
    '<img src="/chart.jpg" alt="file name 5 this month.jpg"><img src="/b" alt="Social networks share the lead.">';
  expect(pictures(html).map((p) => [p.url.slice(base.origin.length), p.caption])).toEqual([
    ["/b", "Social networks share the lead."],
    ["/a", undefined],
    ["/market-share.png", undefined],
    ["/pixel-10.png", undefined],
    ["/chart.jpg", undefined],
  ]);
  for (const url of ["/og.png", "/social/title", "/api/og?title=abc", "/twitter-card.png", "/open-graph.png"])
    expect(storyPictures('<meta property="og:image" content="' + url + '">', base).preview).toBeUndefined();
  expect(
    storyPictures("<meta name='twitter:image' content='/default'><meta content='photo.jpg' property='og:image'>", base)
      .preview,
  ).toBe("https://journal.test/news/photo.jpg");
});

it("uses the main article, a repository's README and the caption of a whole arXiv figure", () => {
  const body = '<article><img src="/a"></article><article>' + "text ".repeat(12) + '<img src="/b"></article>';
  expect(pictures(body)).toEqual([{ url: "https://journal.test/b" }]);
  expect(
    storyPictures(
      '<img src="/no"><article class="markdown-body"><a href="/docs"><img src="yes"></a></article>',
      new URL("https://github.com/team/tool"),
    ).pictures,
  ).toEqual([{ url: "https://github.com/team/yes" }]);
  const paper =
    '<figure class="ltx_table"><img src="table"></figure><figure class="ltx_figure"><figure class="ltx_figure_panel"><img src="a"><figcaption>(a)</figcaption></figure><figcaption>All panels</figcaption></figure>';
  expect(storyPictures(paper, new URL("https://arxiv.org/html/2412.12345")).pictures).toEqual([
    { url: "https://arxiv.org/html/a", caption: "All panels" },
  ]);
});

it("keeps the file name and signed query when a publisher uses a space", () => {
  expect(pictures('<img src="/uploads/June chart.png?sig=a%20b&n=1">')).toEqual([
    { url: "https://journal.test/uploads/June%20chart.png?sig=a%20b&n=1" },
  ]);
  expect(pictures('<img src="x"><img src="chart.png" alt="Silicon output rose by 15%.">')).toHaveLength(2);
});

it("rejects local addresses, credentials and non-web URLs", () => {
  for (const url of [
    "file:///a",
    "data:,a",
    "http://0x7f000001/a",
    "http://[::1]",
    "http://host.local",
    "http://10.1.0.1",
    "http://172.18.2.1",
    "https://me@journal.test/page",
    "http://169.254.169.254",
  ])
    expect(webAddress(url)).toBeUndefined();
});
