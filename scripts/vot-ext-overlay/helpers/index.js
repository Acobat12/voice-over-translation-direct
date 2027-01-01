import { VideoService as CoreVideoService } from "@vot.js/core/types/service";
import { ExtVideoService } from "../types/service.js";
import AnthropicSkilljarHelper from "./AnthropicSkilljarHelper.js";
import AppleDeveloperHelper from "./appledeveloper.js";
import ArchiveHelper from "./archive.js";
import ArtstationHelper from "./artstation.js";
import BannedVideoHelper from "./bannedvideo.js";
import BilibiliHelper from "./bilibili.js";
import BitchuteHelper from "./bitchute.js";
import BitviewHelper from "./bitview.js";
import BunkrHelper from "./bunkr.js";
import BunnyStreamHelper from "./bunnystream.js";
import CloudMailRuHelper from "./CloudMailRuHelper.js";
import CloudflareStreamHelper from "./cloudflarestream.js";
import CoursehunterLikeHelper from "./coursehunterLike.js";
import CourseraHelper from "./coursera.js";
import DailymotionHelper from "./dailymotion.js";
import DataCampHelper from "./datacamp.js";
import DeeplearningAIHelper from "./deeplearningai.js";
import DouyinHelper from "./douyin.js";
import DzenHelper from "./dzen.js";
import EggheadHelper from "./egghead.js";
import EpicGamesHelper from "./epicgames.js";
import EpornerHelper from "./eporner.js";
import FacebookHelper from "./facebook.js";
import GoogleDriveHelper from "./googledrive.js";
import IgnHelper from "./ign.js";
import IMDBHelper from "./imdb.js";
import IncestflixHelper from "./incestflix.js";
import JoveHelper from "./jove.js";
import KickHelper from "./kick.js";
import KickstarterHelper from "./kickstarter.js";
import KodikHelper from "./kodik.js";
import LinkedinHelper from "./linkedin.js";
import LoomHelper from "./loom.js";
import MailRuHelper from "./mailru.js";
import MediafileHelper from "./mediafile.js";
import ModDBHelper from "./moddb.js";
import NHKHelper from "./NHKHelper.js";
import NHKJapanHelper from "./NHKJapanHelper.js";
import NetacadHelper from "./netacad.js";
import NewgroundsHelper from "./newgrounds.js";
import NicoNicoHelper from "./niconico.js";
import NineGAGHelper from "./nine_gag.js";
import NoodleMagazineHelper from "./noodlemagazine.js";
import OdyseeHelper from "./odysee.js";
import OKRuHelper from "./okru.js";
import OlympicsReplayHelper from "./olympicsreplay.js";
import OracleLearnHelper from "./oraclelearn.js";
import PatreonHelper from "./patreon.js";
import PeertubeHelper from "./peertube.js";
import PicartoHelper from "./picarto.js";
import PornhubHelper from "./pornhub.js";
import PornTNHelper from "./porntn.js";
import PreserveTubeHelper from "./preservetube.js";
import RedditHelper from "./reddit.js";
import RtNewsHelper from "./rtnews.js";
import Rule34VideoHelper from "./rule34video.js";
import RumbleHelper from "./rumble.js";
import RutubeHelper from "./rutube.js";
import SapHelper from "./sap.js";
import SkilljarHelper from "./skilljar.js";
import SpankBangHelper from "./spankbang.js";
import TelegramHelper from "./telegram.js";
import ThisVidHelper from "./thisvid.js";
import TikTokHelper from "./tiktok.js";
import TrovoHelper from "./trovo.js";
import TwitchHelper from "./twitch.js";
import TwitterHelper from "./twitter.js";
import UdemyHelper from "./udemy.js";
import VimeoHelper from "./vimeo.js";
import VKHelper from "./vk.js";
import WatchPornToHelper from "./watchpornto.js";
import WeiboHelper from "./weibo.js";
import WeverseHelper from "./weverse.js";
import XHamsterHelper from "./xhamster.js";
import XVideosHelper from "./xvideos.js";
import YandexDiskHelper from "./yandexdisk.js";
import YoukuHelper from "./youku.js";
import YoutubeHelper from "./youtube.js";
import ZDFHelper from "./zdf.js";

export * as VideoJSHelper from "../players/videojs.js";
export * as AnthropicSkilljarHelper from "./AnthropicSkilljarHelper.js";
export * as AppleDeveloperHelper from "./appledeveloper.js";
export * as ArchiveHelper from "./archive.js";
export * as ArtstationHelper from "./artstation.js";
export * as BannedVideoHelper from "./bannedvideo.js";
export * as BilibiliHelper from "./bilibili.js";
export * as BitchuteHelper from "./bitchute.js";
export * as BitviewHelper from "./bitview.js";
export * as BunkrHelper from "./bunkr.js";
export * as BunnyStreamHelper from "./bunnystream.js";
export * as CloudMailRuHelper from "./CloudMailRuHelper.js";
export * as CloudflareStreamHelper from "./cloudflarestream.js";
export * as CoursehunterLikeHelper from "./coursehunterLike.js";
export * as CourseraHelper from "./coursera.js";
export * as DailymotionHelper from "./dailymotion.js";
export * as DataCampHelper from "./datacamp.js";
export * as DeeplearningAIHelper from "./deeplearningai.js";
export * as DouyinHelper from "./douyin.js";
export * as DzenHelper from "./dzen.js";
export * as EggheadHelper from "./egghead.js";
export * as EpicGamesHelper from "./epicgames.js";
export * as EpornerHelper from "./eporner.js";
export * as FacebookHelper from "./facebook.js";
export * as GoogleDriveHelper from "./googledrive.js";
export * as IgnHelper from "./ign.js";
export * as IMDBHelper from "./imdb.js";
export * as IncestflixHelper from "./incestflix.js";
export * as JoveHelper from "./jove.js";
export * as KickHelper from "./kick.js";
export * as KickstarterHelper from "./kickstarter.js";
export * as KodikHelper from "./kodik.js";
export * as LinkedinHelper from "./linkedin.js";
export * as LoomHelper from "./loom.js";
export * as MailRuHelper from "./mailru.js";
export * as MediafileHelper from "./mediafile.js";
export * as ModDBHelper from "./moddb.js";
export * as NHKHelper from "./NHKHelper.js";
export * as NHKJapanHelper from "./NHKJapanHelper.js";
export * as NetacadHelper from "./netacad.js";
export * as NewgroundsHelper from "./newgrounds.js";
export * as NicoNicoHelper from "./niconico.js";
export * as NineGAGHelper from "./nine_gag.js";
export * as NoodleMagazineHelper from "./noodlemagazine.js";
export * as OdyseeHelper from "./odysee.js";
export * as OKRuHelper from "./okru.js";
export * as OlympicsReplayHelper from "./olympicsreplay.js";
export * as OracleLearnHelper from "./oraclelearn.js";
export * as PatreonHelper from "./patreon.js";
export * as PeertubeHelper from "./peertube.js";
export * as PicartoHelper from "./picarto.js";
export * as PornhubHelper from "./pornhub.js";
export * as PornTNHelper from "./porntn.js";
export * as PreserveTubeHelper from "./preservetube.js";
export * as RedditHelper from "./reddit.js";
export * as RtNewsHelper from "./rtnews.js";
export * as Rule34VideoHelper from "./rule34video.js";
export * as RumbleHelper from "./rumble.js";
export * as RutubeHelper from "./rutube.js";
export * as SapHelper from "./sap.js";
export * as SkilljarHelper from "./skilljar.js";
export * as SpankBangHelper from "./spankbang.js";
export * as TelegramHelper from "./telegram.js";
export * as ThisVidHelper from "./thisvid.js";
export * as TikTokHelper from "./tiktok.js";
export * as TrovoHelper from "./trovo.js";
export * as TwitchHelper from "./twitch.js";
export * as TwitterHelper from "./twitter.js";
export * as UdemyHelper from "./udemy.js";
export * as UmpSDK from "./ump.js";
export { UmpHelper } from "./ump.js";
export * as VimeoHelper from "./vimeo.js";
export * as VKHelper from "./vk.js";
export * as WatchPornToHelper from "./watchpornto.js";
export * as WeiboHelper from "./weibo.js";
export * as WeverseHelper from "./weverse.js";
export * as XHamsterHelper from "./xhamster.js";
export * as XVideosHelper from "./xvideos.js";
export * as YandexDiskHelper from "./yandexdisk.js";
export * as YoukuHelper from "./youku.js";
export * as YoutubeHelper from "./youtube.js";
export * as ZDFHelper from "./zdf.js";
export const availableHelpers = {
  [ExtVideoService.NHK]: NHKHelper,
  [ExtVideoService.NHKJapan]: NHKJapanHelper,
  [CoreVideoService.mailru]: MailRuHelper,
  [ExtVideoService.cloudmailru]: CloudMailRuHelper,
  [CoreVideoService.weverse]: WeverseHelper,
  [CoreVideoService.weibo]: WeiboHelper,
  [CoreVideoService.kodik]: KodikHelper,
  [CoreVideoService.patreon]: PatreonHelper,
  [CoreVideoService.reddit]: RedditHelper,
  [CoreVideoService.bannedvideo]: BannedVideoHelper,
  [CoreVideoService.kick]: KickHelper,
  [CoreVideoService.appledeveloper]: AppleDeveloperHelper,
  [CoreVideoService.epicgames]: EpicGamesHelper,
  [CoreVideoService.odysee]: OdyseeHelper,
  [CoreVideoService.coursehunterLike]: CoursehunterLikeHelper,
  [CoreVideoService.twitch]: TwitchHelper,
  [CoreVideoService.sap]: SapHelper,
  [CoreVideoService.jove]: JoveHelper,
  [CoreVideoService.linkedin]: LinkedinHelper,
  [CoreVideoService.vimeo]: VimeoHelper,
  [CoreVideoService.yandexdisk]: YandexDiskHelper,
  [CoreVideoService.vk]: VKHelper,
  [CoreVideoService.trovo]: TrovoHelper,
  [CoreVideoService.incestflix]: IncestflixHelper,
  [CoreVideoService.porntn]: PornTNHelper,
  [CoreVideoService.googledrive]: GoogleDriveHelper,
  [CoreVideoService.bilibili]: BilibiliHelper,
  [CoreVideoService.xvideos]: XVideosHelper,
  [CoreVideoService.xhamster]: XHamsterHelper,
  [CoreVideoService.spankbang]: SpankBangHelper,
  [CoreVideoService.rule34video]: Rule34VideoHelper,
  [CoreVideoService.picarto]: PicartoHelper,
  [CoreVideoService.olympicsreplay]: OlympicsReplayHelper,
  [CoreVideoService.watchpornto]: WatchPornToHelper,
  [CoreVideoService.archive]: ArchiveHelper,
  [CoreVideoService.dailymotion]: DailymotionHelper,
  [CoreVideoService.youku]: YoukuHelper,
  [CoreVideoService.egghead]: EggheadHelper,
  [CoreVideoService.newgrounds]: NewgroundsHelper,
  [CoreVideoService.okru]: OKRuHelper,
  [CoreVideoService.peertube]: PeertubeHelper,
  [CoreVideoService.eporner]: EpornerHelper,
  [CoreVideoService.bitchute]: BitchuteHelper,
  [CoreVideoService.rutube]: RutubeHelper,
  [CoreVideoService.facebook]: FacebookHelper,
  [CoreVideoService.rumble]: RumbleHelper,
  [CoreVideoService.twitter]: TwitterHelper,
  [CoreVideoService.pornhub]: PornhubHelper,
  [CoreVideoService.tiktok]: TikTokHelper,
  [CoreVideoService.proxitok]: TikTokHelper,
  [CoreVideoService.nine_gag]: NineGAGHelper,
  [CoreVideoService.youtube]: YoutubeHelper,
  [CoreVideoService.preservetube]: PreserveTubeHelper,
  [CoreVideoService.invidious]: YoutubeHelper,
  [CoreVideoService.piped]: YoutubeHelper,
  [CoreVideoService.zdf]: ZDFHelper,
  [CoreVideoService.dzen]: DzenHelper,
  [CoreVideoService.bunnystream]: BunnyStreamHelper,
  [CoreVideoService.cloudflarestream]: CloudflareStreamHelper,
  [CoreVideoService.loom]: LoomHelper,
  [CoreVideoService.rtnews]: RtNewsHelper,
  [CoreVideoService.bitview]: BitviewHelper,
  [CoreVideoService.thisvid]: ThisVidHelper,
  [CoreVideoService.ign]: IgnHelper,
  [CoreVideoService.bunkr]: BunkrHelper,
  [CoreVideoService.imdb]: IMDBHelper,
  [CoreVideoService.telegram]: TelegramHelper,
  [CoreVideoService.niconico]: NicoNicoHelper,
  [CoreVideoService.noodlemagazine]: NoodleMagazineHelper,
  [ExtVideoService.udemy]: UdemyHelper,
  [ExtVideoService.coursera]: CourseraHelper,
  [ExtVideoService.douyin]: DouyinHelper,
  [ExtVideoService.artstation]: ArtstationHelper,
  [ExtVideoService.kickstarter]: KickstarterHelper,
  [ExtVideoService.datacamp]: DataCampHelper,
  [ExtVideoService.oraclelearn]: OracleLearnHelper,
  [ExtVideoService.deeplearningai]: DeeplearningAIHelper,
  [ExtVideoService.netacad]: NetacadHelper,
  [ExtVideoService.mediafile]: MediafileHelper,
  moddb: ModDBHelper,
  [ExtVideoService.skilljar]: SkilljarHelper,
  [ExtVideoService.anthropicskilljar]: AnthropicSkilljarHelper,
};
export default class VideoHelper {
  helpersData;
  constructor(helpersData = {}) {
    this.helpersData = helpersData;
  }
  getHelper(service) {
    return new availableHelpers[service](this.helpersData);
  }
}
