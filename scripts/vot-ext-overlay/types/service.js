import { VideoService as CoreVideoService } from "@vot.js/core/types/service";
export var ExtVideoService;
((ExtVideoService) => {
  ExtVideoService["udemy"] = "udemy";
  ExtVideoService["coursera"] = "coursera";
  ExtVideoService["douyin"] = "douyin";
  ExtVideoService["NHK"] = "NHK";
  ExtVideoService["NHKJapan"] = "NHKJapan";
  ExtVideoService["cloudmailru"] = "cloudmailru";
  ExtVideoService["artstation"] = "artstation";
  ExtVideoService["kickstarter"] = "kickstarter";
  ExtVideoService["datacamp"] = "datacamp";
  ExtVideoService["oraclelearn"] = "oraclelearn";
  ExtVideoService["deeplearningai"] = "deeplearningai";
  ExtVideoService["netacad"] = "netacad";
  ExtVideoService["mediafile"] = "mediafile";
  ExtVideoService["skilljar"] = "skilljar";
  ExtVideoService["anthropicskilljar"] = "anthropicskilljar";
})(ExtVideoService || (ExtVideoService = {}));
export const VideoService = {
  ...CoreVideoService,
  ...ExtVideoService,
};
