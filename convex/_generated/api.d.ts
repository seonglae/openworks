/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agentSubscriptions from "../agentSubscriptions.js";
import type * as agentTriggers from "../agentTriggers.js";
import type * as apnsToken from "../apnsToken.js";
import type * as auth from "../auth.js";
import type * as authors from "../authors.js";
import type * as calendar from "../calendar.js";
import type * as chats from "../chats.js";
import type * as cleanup from "../cleanup.js";
import type * as comments from "../comments.js";
import type * as connectors from "../connectors.js";
import type * as contentRevisions from "../contentRevisions.js";
import type * as contentSnapshot from "../contentSnapshot.js";
import type * as contentStore from "../contentStore.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as diet from "../diet.js";
import type * as digest from "../digest.js";
import type * as drawings from "../drawings.js";
import type * as emailDigests from "../emailDigests.js";
import type * as embeddings from "../embeddings.js";
import type * as expressions from "../expressions.js";
import type * as feed from "../feed.js";
import type * as feeds from "../feeds.js";
import type * as figures from "../figures.js";
import type * as flow from "../flow.js";
import type * as github from "../github.js";
import type * as http from "../http.js";
import type * as insights from "../insights.js";
import type * as jobRows from "../jobRows.js";
import type * as jobs from "../jobs.js";
import type * as lib_claimLease from "../lib/claimLease.js";
import type * as lib_contentCounts from "../lib/contentCounts.js";
import type * as lib_plain from "../lib/plain.js";
import type * as lib_storyPictures from "../lib/storyPictures.js";
import type * as lib_workflowDocument from "../lib/workflowDocument.js";
import type * as machine from "../machine.js";
import type * as mailbox from "../mailbox.js";
import type * as notifications from "../notifications.js";
import type * as notion from "../notion.js";
import type * as notionPush from "../notionPush.js";
import type * as paperCards from "../paperCards.js";
import type * as paperLinks from "../paperLinks.js";
import type * as plans from "../plans.js";
import type * as push from "../push.js";
import type * as pushNode from "../pushNode.js";
import type * as research from "../research.js";
import type * as researchChecklists from "../researchChecklists.js";
import type * as researchCitations from "../researchCitations.js";
import type * as researchExperiments from "../researchExperiments.js";
import type * as researchFigures from "../researchFigures.js";
import type * as researchFiles from "../researchFiles.js";
import type * as researchHosts from "../researchHosts.js";
import type * as researchMemos from "../researchMemos.js";
import type * as researchPapers from "../researchPapers.js";
import type * as researchPhaseInfer from "../researchPhaseInfer.js";
import type * as researchRefs from "../researchRefs.js";
import type * as researchReports from "../researchReports.js";
import type * as researchSections from "../researchSections.js";
import type * as researchState from "../researchState.js";
import type * as researchTables from "../researchTables.js";
import type * as researchTex from "../researchTex.js";
import type * as researchVenues from "../researchVenues.js";
import type * as search from "../search.js";
import type * as settings from "../settings.js";
import type * as setup from "../setup.js";
import type * as share from "../share.js";
import type * as suggestions from "../suggestions.js";
import type * as summaries from "../summaries.js";
import type * as summaryAggregates from "../summaryAggregates.js";
import type * as topics from "../topics.js";
import type * as usage from "../usage.js";
import type * as validators from "../validators.js";
import type * as workerDevices from "../workerDevices.js";
import type * as workflows from "../workflows.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agentSubscriptions: typeof agentSubscriptions;
  agentTriggers: typeof agentTriggers;
  apnsToken: typeof apnsToken;
  auth: typeof auth;
  authors: typeof authors;
  calendar: typeof calendar;
  chats: typeof chats;
  cleanup: typeof cleanup;
  comments: typeof comments;
  connectors: typeof connectors;
  contentRevisions: typeof contentRevisions;
  contentSnapshot: typeof contentSnapshot;
  contentStore: typeof contentStore;
  crons: typeof crons;
  dashboard: typeof dashboard;
  diet: typeof diet;
  digest: typeof digest;
  drawings: typeof drawings;
  emailDigests: typeof emailDigests;
  embeddings: typeof embeddings;
  expressions: typeof expressions;
  feed: typeof feed;
  feeds: typeof feeds;
  figures: typeof figures;
  flow: typeof flow;
  github: typeof github;
  http: typeof http;
  insights: typeof insights;
  jobRows: typeof jobRows;
  jobs: typeof jobs;
  "lib/claimLease": typeof lib_claimLease;
  "lib/contentCounts": typeof lib_contentCounts;
  "lib/plain": typeof lib_plain;
  "lib/storyPictures": typeof lib_storyPictures;
  "lib/workflowDocument": typeof lib_workflowDocument;
  machine: typeof machine;
  mailbox: typeof mailbox;
  notifications: typeof notifications;
  notion: typeof notion;
  notionPush: typeof notionPush;
  paperCards: typeof paperCards;
  paperLinks: typeof paperLinks;
  plans: typeof plans;
  push: typeof push;
  pushNode: typeof pushNode;
  research: typeof research;
  researchChecklists: typeof researchChecklists;
  researchCitations: typeof researchCitations;
  researchExperiments: typeof researchExperiments;
  researchFigures: typeof researchFigures;
  researchFiles: typeof researchFiles;
  researchHosts: typeof researchHosts;
  researchMemos: typeof researchMemos;
  researchPapers: typeof researchPapers;
  researchPhaseInfer: typeof researchPhaseInfer;
  researchRefs: typeof researchRefs;
  researchReports: typeof researchReports;
  researchSections: typeof researchSections;
  researchState: typeof researchState;
  researchTables: typeof researchTables;
  researchTex: typeof researchTex;
  researchVenues: typeof researchVenues;
  search: typeof search;
  settings: typeof settings;
  setup: typeof setup;
  share: typeof share;
  suggestions: typeof suggestions;
  summaries: typeof summaries;
  summaryAggregates: typeof summaryAggregates;
  topics: typeof topics;
  usage: typeof usage;
  validators: typeof validators;
  workerDevices: typeof workerDevices;
  workflows: typeof workflows;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
