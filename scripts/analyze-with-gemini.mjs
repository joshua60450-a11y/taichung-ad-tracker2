/**
 * Gemini 免費多模態 AI 廣告分析模組 + 零漏洞台中建案嚴格過濾器
 *
 * 過濾原則（寧可嚴格，絕不放進外縣市）：
 * 1. 一票否決：外縣市市話區碼（02/03/037/04-7/04-8/049/05/06/07/08/089）直接排除
 * 2. 一票否決：粉專名或標題出現外縣市/外縣市重劃區（桃園青埔、新竹竹北、彰化員林、南投草屯、台南南科/安平、高雄左營/楠梓等）直接排除
 * 3. 一票否決：內文出現外縣市基地/熱區詞（如「15分鐘到台中，員林新案」），若無台中市話 (04-2/04-3) 直接排除
 * 4. 嚴格移除撞名詞：不再用裸字「興大」(會撞復興大道)、「七期/八期」(會撞外縣市第七期)、「機捷特區」(會撞桃園A7/A20)、「清水/太平/大雅」(會撞外縣市路名)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPEAL_CATEGORIES, APPEAL_LABELS, TAICHUNG_DISTRICTS, TAICHUNG_ZONES } from './config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../web');
let cachedAiClient = null;
let cachedAiKey = '';
const DEFAULT_MODEL_CHAIN = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const exhaustedModels = new Set();

function getModelChain() {
  const primary = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  if (process.env.NO_MODEL_FALLBACK === 'true') return [primary];
  return [...new Set([primary, ...DEFAULT_MODEL_CHAIN])];
}

function isDailyQuotaError(err) {
  const msg = String(err?.message || '');
  const status = Number(err?.status || err?.code || 0);
  return (
    (status === 429 || /RESOURCE_EXHAUSTED|429/.test(msg)) &&
    /per day|daily|GenerateRequestsPerDay|limit:\s*0/i.test(msg)
  );
}

/**
 * 檢查免費備援模型鏈（預設 gemini-3.5-flash-lite → gemini-3.1-flash-lite）是否已全部達今日上限
 */
export function areAllGeminiModelsExhausted() {
  return getModelChain().every((m) => exhaustedModels.has(m));
}

// 嚴格的「台中市市話」格式（相容半/全形括號 (04)/（04）、空格/橫線/點號、以及 10 碼純數字 0422558888，絕不誤判 8 碼日期）
const TAICHUNG_PHONE_RE =
  /(?:^|[^\d])(?:[(（]04[)）][\s\-－.·]*[23]\d{2,3}[\s\-－.·]?\d{4}|04[\s\-－.·]+[23]\d{2,3}[\s\-－.·]?\d{4}|04[23]\d{2,3}[\s\-－.·]\d{4}|04[23]\d{7})(?!\d)/;

// 外縣市市話區碼（02 雙北、03 桃竹宜花、037 苗栗、04-7/8 彰化、049 南投、05 雲嘉、06 台南、07 高雄、08 屏東、089 台東）
const OTHER_PHONE_RE =
  /(?:^|[^\d])(?:(?:[(（](?:02|03|037|049|05|06|07|08|089)[)）][\s\-－.·]*|(?:02|03|037|049|05|06|07|08|089)[\s\-－.·]+)\d{3,4}[\s\-－.·]?\d{3,4}|(?:[(（]04[)）][\s\-－.·]*|04[\s\-－.·]+)[78]\d{2,3}[\s\-－.·]?\d{3,4})(?!\d)/;

// 明確屬於「台中市獨有」的行政區、地標、重劃區（同時支援中文與阿拉伯數字期數，剔除易與外縣市撞名的裸字）
const TAICHUNG_EXCLUSIVE_RE =
  /(台中市|臺中市|台中|臺中|北屯|西屯|南屯|烏日|大里|潭子|沙鹿|梧棲|豐原|葫蘆墩|龍井|霧峰|神岡|后里|大甲|外埔|石岡|東勢|新社|大肚|太平(?:區|新光|育賢|樹孝|坪林|宜欣|新案|建案)|台中太平|清水(?:區|市鎮|新市鎮|港區|西寧|槺榔|高美|紫雲巖|海線|車站|火車站|新案|建案)|台中清水|大雅(?:區|中科|學府|雅潭|神林|新案|建案)|台中大雅|嘉麗建設|勤碩建設|水湳|單元(?:一|二|三|五|八|十二|1|2|3|5|8|12)(?!\d)|漢神洲際|洲際棒球場|台中港|北屯總站|中友百貨|中友旁|一中商圈|逢甲|草悟道|勤美|科博館|國圖館|國資圖|中興大學|興大康橋|興大生活圈|興大附中|興大特區|大慶站|豐樂公園|823公園|松強國小|松竹站|松竹商圈|崇德松竹|崇德十路|舊社站|南興公園|台中中央公園|秋紅谷|台中國家歌劇院|台灣大道|臺灣大道|文心路|崇德路|公益路|市政路|五權西路|向上路|太原路|旱溪|大坑|嶺東|文山國小|東海商圈|中國醫|台74|74快速|74號道|74號國道|中科特區|廍子|廓子|新光重劃|市醫特區|康橋水岸|(?:七|八|十二|十三|十四|7|8|12|13|14)期(?:重劃|市政|核心|特區|新案|新建案|首發|生活圈|公園|門牌|資產))/i;

// 明確屬於「外縣市」的縣市、行政區與熱門重劃區（易撞名詞一律要求加上 區/市/鎮/鄉 或縣市前綴，絕不誤殺 新市鎮/買新屋/南屯文山/水湳副都心/平實總價/三民路/三重制震/樹林/大橋/水上/大園道！）
const OTHER_CITY_RE =
  /(台北|臺北|新北|基隆|桃園|中壢|青埔|中壢海華|海華特區|八德區|桃園八德|龜山區|桃園龜山|蘆竹區|桃園蘆竹|楊梅區|桃園楊梅|龍潭區|桃園龍潭|平鎮區|桃園平鎮|大園區|桃園大園|觀音區|桃園觀音|新屋區|桃園新屋|大溪區|桃園大溪|過嶺|小檜溪|中路特區|桃園藝文特區|桃園經國特區|草漯|客運園區|\bA(?:7|10|17|18|19|20|21|22)\b|A(?:7|10|17|18|19|20|21|22)機捷|機捷A\d|林口|淡水|淡海|板橋|三重區|新北三重|新莊|中和區|新北中和|永和區|新北永和|土城區|新北土城|汐止|樹林區|新北樹林|三峽|五股|新店區|新北新店|央北|江翠|二重疏洪|二重重劃|三重二重|塭仔圳|頭前重劃|新莊頭前|新莊副都心|洲子洋|北大特區|鳳鳴重劃|鶯歌鳳鳴|安坑|內湖|南港|松山區|士林|北投|文山區|台北文山|萬華|新竹|竹北|竹東|香山區|新竹香山|竹科|關埔|新豐鄉|新竹新豐|湖口|芎林|寶山鄉|新竹寶山|新埔鎮|新竹新埔|苗栗|竹南|頭份|後龍|苑裡|通霄|彰化|員林|鹿港|和美鎮|彰化和美|溪湖|二林|田中鎮|彰化田中|北斗鎮|彰化北斗|花壇|大村|秀水鄉|彰化秀水|伸港|福興鄉|彰化福興|埔心|永靖|社頭|南投|草屯|埔里|竹山鎮|南投竹山|名間|中興新村|雲林|斗六|虎尾|斗南|北港|西螺|嘉義|太保|朴子|民雄|水上鄉|嘉義水上|湖子內|台南|臺南|永康區|台南永康|安平區|台南安平|安南區|台南安南|善化區|台南善化|新市區|台南新市|歸仁區|台南歸仁|仁德區|台南仁德|新營|佳里|麻豆|南科|平實重劃|平實營區|平實特區|九份子|舉喜|水交社|台南鹽行|永康鹽行|東橋重劃|台南東橋|永康大橋|台南大橋|高雄|左營|楠梓|鼓山區|高雄鼓山|鳳山區|高雄鳳山|三民區|高雄三民|苓雅區|高雄苓雅|前鎮區|高雄前鎮|橋頭區|橋頭新市鎮|高雄橋頭|仁武|小港區|高雄小港|岡山區|高雄岡山|路竹|大寮|林園區|高雄林園|鳥松|梓官|農16|農十六|亞灣|亞洲新灣區|高雄大學|高大特區|中都重劃|高雄中都|屏東|潮州|東港|宜蘭|羅東|礁溪|頭城|冬山|花蓮|吉安|台東|臺東|澎湖|金門)/i;

// 外縣市正式縣市名（出現在地址或標題時直接排除）
const OTHER_CITY_FORMAL_RE =
  /(台北市|臺北市|新北市|基隆市|桃園市|新竹市|新竹縣|苗栗縣|苗栗市|彰化縣|彰化市|南投縣|南投市|雲林縣|嘉義市|嘉義縣|台南市|臺南市|高雄市|屏東縣|屏東市|宜蘭縣|宜蘭市|花蓮縣|花蓮市|台東縣|臺東縣)/;

// 100% 明確「非新建案」的內文排除詞（絕不放入健身房、瑜伽、身心靈、廚具、家具、診所、補習班等建案公設／生活機能常用詞，也不放代銷法定揭露的經紀人詞！）
const NON_PROJECT_BODY_RE =
  /(中古屋|二手屋|房仲|永慶不動產|永慶房屋|信義房屋|台灣房屋|住商不動產|中信房屋|21世紀不動產|屋主超想賣|屋主急售|屋主惜售|屋主自售|屋主誠售|屋主割愛|屋主降價|低於實價登錄|低於實登|增建滿|(?:\d+米)?活巷|AI清空|專任委託|獨家專任|一般委託|仲介費|物件編號|物件特色|秒殺案|超級秒殺|屋齡\s*[1-9]\d*\s*年|孝親透天|墨爾本|雪梨(?!歌劇院)|布里斯本|黃金海岸|澳洲置產|澳洲房產|東京置產|大阪置產|日本置產|日本房產|泰國置產|曼谷置產|馬來西亞置產|吉隆坡置產|杜拜置產|杜拜房產|英國置產|倫敦置產|美國置產|柬埔寨置產|越南置產|新加坡置產|海外置產|海外房產|海外不動產|澳幣|日圓|泰銖|英鎊|美金|台幣[\d,.]+萬起|月租收入|每月[\d,.]+萬\+?租金收入|套房出租|包租代管|法拍屋|貸款代辦|二胎房貸|窗簾專賣|搬家公司|冷氣清洗|洗衣機清洗|清洗[^\n，。！!]{0,6}(?:水塔|水管)|洗水塔|洗水管|水塔清洗|水管清洗|通水管|通馬桶|居家清潔|抓漏|除蟲消毒|試躺|睡姿|枕頭|裝潢統包|油漆工程|水電維修|衛浴改裝|地板施工|採光罩施工|鐵皮屋搭建|能量屋|佛教密宗|穢跡金剛|奇蹟課程|轉魔成佛|塔羅占卜|算命|紫微斗數|梵唱|財寶福袋|開運招財|水晶手鍊|微整形|美容美甲)/;

// 僅檢查「粉專名稱（page_name）」的非建案產業詞（絕不掃 CTA 標題 link_title，避免誤殺建案寫「買房送裝潢」「大客餐廳」「鄰近咖啡廳」）
const NON_PROJECT_HEADER_RE =
  /(中古屋|二手屋|房仲|不動產|好房網|永慶|信義房屋|台灣房屋|住商不動產|中信房屋|21世紀|遠見房屋|有巢氏|大家房屋|東森房屋|太平洋房屋|群義房屋|買厝|賣厝|台中房產|海外置產|Ray\s*White|租屋|套房出租|包租代管|窗簾|家具|傢俱|傢飾|家居|寢具|枕頭|海絲騰|沙發|床墊|搬家|清洗|清潔|水塔|水管|室內設計|空間設計|設計\s*$|\bDesign\b|裝潢|油漆|水電|廚具|系統櫃|採光罩|鐵皮屋|貸款代辦|二胎|法拍|身心靈|能量屋|靈性|佛教|密宗|占卜|塔羅|算命|命理|紫微|神明|法會|水晶|醫美|微整形|牙醫|植牙|診所|醫師|護理之家|月子中心|補習班|健身房|瑜伽|瑜珈|美容|美甲|美睫|解謎館|密室逃脫|運動島|糊焦瞎|胡椒蝦|燒肉|火鍋|拉麵|咖啡廳|早午餐|手搖飲|餐廳|小吃|民宿|汽車旅館)/i;

// 建案 / 預售屋 / 新成屋正向特徵（移除裸 \d{2}坪 以免誤抓裝潢/中古單戶；支援中文數字兩房/三房與 en-dash 2–3 房）
const REAL_ESTATE_PROJECT_RE =
  /(建案|新建案|預售|新成屋|全新成屋|全新落成|成屋|賞屋|預約賞屋|預約鑑賞|新案鑑賞|新案鑒賞|接待中心|接待會館|禮賓專線|貴賓專線|鑑賞專線|首付|低首付|訂簽|工程零付款|重劃區|建商|建設|地產|完銷|純住宅|智慧住宅|住宅大樓|好宅|豪宅|精品宅|飯店宅|花園宅|水岸宅|公園宅|景觀宅|森態宅|學區宅|捷運宅|高鐵宅|高鐵地王|坪效|公設|[1-4]\s*房|[一二兩三四]房|純[1-4]房|\d{2}\s*[~～\-－–—]\s*\d{2}\s*坪|地坪|建坪|透天|別墅|電梯別墅|成家價|字頭|首購|換屋|開案|潛銷|限量戶|廣告戶|交屋|新案|戶型|平面車位|基地位置|幸福基地|雙衛|邊間|棟距|建蔽率|制震|耐震|梯戶比|地上\d+層|免管理費|防水保固|冠德|順天|茂洋|亞昕|豐邑|富宇|遠雄|惠宇|興富發|精銳|陸府|寶輝|登陽|鉅虹|大城|坤悅|長虹|總太|國泰建設|櫻花建設|聯聚|龍寶|由鉅|忠泰|雙橡園|慶山|國聚|磐鈺|寶佳|麗寶|勝美|和築|佳泰|太子建設|久樘|坤聯發|德鑫|新業|元城|聚合發|親家|允將|立彩|漢宇|達麗|大華建設|鴻邑|富旺|理仁|宏銓|銳宇|佳福|和宜|協勝|勝興|世朋|永盛昌|新峻|宏廈|嘉麗|勤碩|品順|盛築|育堂)/;

/**
 * 檢查單則廣告本身是否為「明確的台中建案」（含失敗原因供 npm run clean 透明顯示）
 * @param {object} adLike
 * @param {{ verifiedPageIds?: Set<string> }} [options]
 */
export function explainTaichungProjectCheck(adLike, options = {}) {
  const pageName = String(adLike.page_name || '');
  const headerText = [adLike.page_name, adLike.project_name, adLike.link_title].filter(Boolean).join(' ');
  const fullText = [headerText, adLike.ad_copy, adLike.link_description].filter(Boolean).join(' ');

  // 1. 排除非新建案產業（只用粉專名檢查產業詞 + 內文僅擋 100% 非建案詞，絕不誤殺「送裝潢」「客餐廳」「公設健身房」）
  const headerBan = pageName.match(NON_PROJECT_HEADER_RE);
  if (headerBan) return { ok: false, reason: `粉專名含非建案詞「${headerBan[0]}」` };

  const bodyBan = fullText.match(NON_PROJECT_BODY_RE);
  if (bodyBan) return { ok: false, reason: `內文含非建案詞「${bodyBan[0]}」` };

  const hasTaichungPhone = TAICHUNG_PHONE_RE.test(fullText);
  const hasOtherPhone = OTHER_PHONE_RE.test(fullText);

  // 2. 外縣市電話區碼一票否決（即使全國建商/房產媒體粉專投台北或高雄案，也一律擋掉）
  if (hasOtherPhone && !hasTaichungPhone) {
    const m = fullText.match(OTHER_PHONE_RE);
    return { ok: false, reason: `外縣市市話「${(m?.[0] || '').trim()}」` };
  }

  // 3. 粉專名或主標題直接寫外縣市/外縣市重劃區直接排除（但若標題已明確寫出台中行政區/重劃區或有台中市話則不誤殺）
  if (OTHER_CITY_RE.test(headerText) && !TAICHUNG_EXCLUSIVE_RE.test(headerText) && !hasTaichungPhone) {
    const m = headerText.match(OTHER_CITY_RE);
    return { ok: false, reason: `標題含外縣市「${m?.[0] || ''}」` };
  }

  // 4. 內文出現外縣市正式縣市名且沒有「台中市/臺中市」與台中市話，直接排除
  if (OTHER_CITY_FORMAL_RE.test(fullText) && !/(台中市|臺中市)/.test(fullText) && !hasTaichungPhone) {
    const m = fullText.match(OTHER_CITY_FORMAL_RE);
    return { ok: false, reason: `內文含外縣市「${m?.[0] || ''}」` };
  }

  // 5. 內文出現外縣市地名/重劃區（例如「員林」「青埔」「竹北」），
  //    但若是真實台中建案順口提到「高鐵到台北 / 台北設計團隊」，只要同時具備台中市話或明確台中獨有行政區/重劃區，就不誤殺！
  const hasExplicitTaichungArea =
    /(北屯|西屯|南屯|烏日|大里|潭子|沙鹿|梧棲|豐原|葫蘆墩|龍井|霧峰|神岡|后里|大甲|大肚|太平區|清水區|大雅區|水湳|十四期|14期|十三期|13期|單元十二|單元12|單元二|單元一|台中市|臺中市)/.test(
      fullText
    );
  if (OTHER_CITY_RE.test(fullText) && !hasTaichungPhone && !hasExplicitTaichungArea) {
    const m = fullText.match(OTHER_CITY_RE);
    return { ok: false, reason: `內文含外縣市熱區「${m?.[0] || ''}」且無明確台中基地訊號` };
  }

  // 6. 指定必抓粉專（使用者手動加入 WATCHLIST_PAGES）允許短文案不重複寫台中與建案詞
  if (adLike.from_watchlist) return { ok: true, reason: 'watchlist' };

  const pid = adLike.page_id ? String(adLike.page_id) : '';
  const hasRealEstate = REAL_ESTATE_PROJECT_RE.test(fullText);

  // 7. 同粉專已有其他廣告確認為真實台中建案時，允許該粉專的極短文案／純圖片影片廣告一併保留
  if (pid && options.verifiedPageIds?.has(pid)) {
    return { ok: true, reason: 'verified_sibling_page' };
  }

  // 8. 階段二自動展開的粉專廣告：允許不重複寫「台中」，但本身需有建案特徵（或屬於 verifiedPageIds）
  if (adLike.from_verified_page) {
    return hasRealEstate
      ? { ok: true, reason: 'verified_page_with_signal' }
      : { ok: false, reason: '展開粉專廣告缺少建案特徵詞' };
  }

  // 9. 一般關鍵字抓到的廣告：必須同時具備「明確台中訊號」與「建案正向特徵」
  if (!TAICHUNG_EXCLUSIVE_RE.test(fullText) && !hasTaichungPhone) {
    return { ok: false, reason: '缺少明確台中地區或 04-2/04-3 市話' };
  }

  if (!hasRealEstate) {
    return { ok: false, reason: '缺少房地產建案特徵詞（如預售/建案/2-4房/重劃區等）' };
  }

  return { ok: true, reason: 'strict_match' };
}

/**
 * 從現有廣告集合找出「至少有一則明確符合台中建案特徵、且非黑名單」的粉專 ID，
 * 讓這些真實建案粉專底下的極短文案／純圖影前導廣告不會被誤刪，
 * 同時絕不信任未經 Gemini 審核的 `ai_source === 'rule'` 雜訊粉專！
 * @param {Iterable<object>} ads
 * @param {{ geminiOnly?: boolean }} [options]
 */
export function buildVerifiedProjectPageIds(ads, options = {}) {
  const { geminiOnly = false } = options;
  const verified = new Set();
  for (const ad of ads || []) {
    const pid = ad?.page_id ? String(ad.page_id) : '';
    if (!pid) continue;
    // 絕不信任規則降級入庫的廣告（防止「蔚來好宅」「大輔傢飾」等未審核粉專被自動展開或連坐保留）
    if (ad.ai_source === 'rule') continue;
    if (geminiOnly && ad.ai_source !== 'gemini' && !ad.from_watchlist) continue;
    const pageName = String(ad.page_name || '');
    const fullText = [ad.page_name, ad.project_name, ad.link_title, ad.ad_copy, ad.link_description]
      .filter(Boolean)
      .join(' ');
    if (NON_PROJECT_HEADER_RE.test(pageName) || NON_PROJECT_BODY_RE.test(fullText)) continue;
    if (OTHER_PHONE_RE.test(fullText) && !TAICHUNG_PHONE_RE.test(fullText)) continue;
    if (
      ad.from_watchlist ||
      (REAL_ESTATE_PROJECT_RE.test(fullText) && (TAICHUNG_EXCLUSIVE_RE.test(fullText) || TAICHUNG_PHONE_RE.test(fullText)))
    ) {
      verified.add(pid);
    }
  }
  return verified;
}

/**
 * 零漏洞嚴格驗證是否為「台中市建案」（可供抓取後與 npm run clean 共用）
 */
export function isStrictlyTaichungProject(adLike, options = {}) {
  return explainTaichungProjectCheck(adLike, options).ok;
}

/**
 * 智慧行政區推斷（先比對具體三字區名與重劃區地標，避免「北區」搶先誤判「北屯區」或「大安」誤判）
 */
const ZONE_TO_DISTRICT = [
  { re: /(機捷特區|十四期|14期|單元十二|單元12|北屯總站|松竹站|松竹商圈|舊社站|市醫特區|漢神洲際|洲際棒球場|823公園|松強國小|崇德十路|廍子|廓子)/, district: '北屯區' },
  { re: /(水湳|七期|7期|十二期|12期|單元一|單元1(?!\d)|逢甲|秋紅谷|歌劇院|中科特區)/, district: '西屯區' },
  { re: /(十三期|13期|單元二|單元2|單元三|單元3|單元五|單元5|八期|8期|豐樂公園|文心森林|嶺東|文山國小)/, district: '南屯區' },
  { re: /(烏日高鐵|高鐵特區|高鐵娛樂城)/, district: '烏日區' },
  { re: /(台中港|三井\s*Outlet)/i, district: '梧棲區' },
  { re: /(西寧國小|清水新市鎮|清水市鎮|高美濕地)/, district: '清水區' },
  { re: /(新光重劃|樹孝商圈|育賢路)/, district: '太平區' },
  { re: /(康橋水岸|大里二期)/, district: '大里區' },
  { re: /(中友|一中商圈|中國醫)/, district: '北區' },
  { re: /(草悟道|勤美|科博館|審計新村)/, district: '西區' },
  { re: /(國圖館|國資圖|中興大學|興大生活圈|大慶站)/, district: '南區' },
  { re: /(LaLaport|帝國糖廠|干城)/i, district: '東區' },
];

export function inferTaichungDistrict(text) {
  const s = String(text || '');
  // 1. 先檢查明確 3 字行政區（北屯/西屯/南屯/烏日/太平/大里...），避開「大安」撞名
  const specificDistricts = TAICHUNG_DISTRICTS.filter((d) => d.length >= 3 && d !== '大安區');
  const foundSpecific = specificDistricts.find((d) => s.includes(d) || s.includes(d.replace('區', '')));
  if (foundSpecific) return foundSpecific;

  // 2. 再用台中重劃區/專屬地標反推行政區
  const byZone = ZONE_TO_DISTRICT.find((z) => z.re.test(s));
  if (byZone) return byZone.district;

  // 3. 最後才檢查二字區名與大安區（必須完整寫出「區」字，避免誤判）
  const shortDistricts = ['中區', '東區', '南區', '西區', '北區', '大安區'];
  const foundShort = shortDistricts.find((d) => s.includes(d));
  if (foundShort) return foundShort;

  return '台中市';
}

const SYSTEM_PROMPT = `你是台灣房地產數位行銷分析師，專門分析「台中市」預售屋與新成屋建案的社群廣告（FB / IG / Threads）。

請根據提供的廣告粉專名稱、廣告文案（以及若有提供的廣告圖片），嚴格回傳 JSON 格式，不要加上任何額外說明文字。

嚴格判斷規則：
1. is_taichung_project（請**同時檢查文字與附圖**，寧可嚴格也絕不誤放雜訊）：
   - **只有**當建案基地明確位於「台中市」且屬於「新建案 / 預售屋 / 新成屋 / 建商代銷推案」時才為 true。
   - 若輸入附有「**已確認為台中市建案粉專**」的備註，代表同粉專其他廣告已由 AI 驗證為台中新建案；就算本則為極短前導／開箱文案未重複寫出「台中」，**只要沒有明確屬於外縣市、中古屋或非建案產業，就必須判為 true**。
   - **嚴格排除外縣市**：任何其他縣市（雙北、桃園青埔/A7/A20、新竹竹北、苗栗頭份竹南、彰化員林、南投草屯、雲林嘉義、台南南科/安平、高雄左營/楠梓等），即使文案寫「15分鐘到台中高鐵」也必須為 false！
   - **嚴格排除海外房產與說明會**：澳洲（墨爾本/雪梨/布里斯本/黃金海岸）、日本（東京/大阪）、泰國（曼谷）、馬來西亞、杜拜、歐美等海外置產／租金投報廣告，**即使在台中飯店（如李方艾美、林酒店、日月千禧）舉辦說明會也必須為 false！**
   - **嚴格排除中古屋／二手屋／個人房仲物件**：凡出現「開價」「屋主急售/超想賣/自售/降價」「低於實價登錄」「增建滿」「活巷」「AI清空圖」「秒殺案」「物件特色」「屋齡多年」「孝親透天」等，**或圖片明顯為老舊透天、傳統瓷磚外牆、鐵皮加蓋、貼紅春聯舊宅、有人居住雜物實拍照**，一律必須為 false！
   - **嚴格排除非新建案產業**：室內設計／空間設計／舊屋翻新裝潢、家具／傢飾／家居／床墊／枕頭／寢具／窗簾、居家清潔／清洗水塔／清洗水管／冷氣清洗、租屋、包租代管、貸款、診所、宗教身心靈、餐飲、活動展演等，一律必須為 false！
2. primary_appeal：必須從以下清單中選出「最核心的 1 個」主訴求：
${APPEAL_CATEGORIES.map((c) => `- ${c.label}（${c.description}）`).join('\n')}
3. secondary_appeals：從上述清單中選出**確實有在文案或圖片中明確主打**的其他次訴求（0 到 3 個，不可與 primary_appeal 重複；沒特別強調的不要硬湊）。
4. **「品牌建商」嚴格標準**：只有當文案或圖片真的把建商實力、上市櫃背景、豪宅團隊、知名建築大師、國際設計獎、多年深耕口碑或防水／結構保固當作賣點時，才可以標記「品牌建商」。**絕對不要**只因為粉專名稱、公司全名或 hashtag 出現「XX建設」「XX開發」「XX建築」就標記「品牌建商」！
5. project_name：請優先從文案或圖片抽出「真正的建案案名」（例如「新峻初耘」「遠雄幸福成」），不要只填建商公司全名（例如「新峻建設有限公司」）；真的完全沒有案名時才填粉專名。
6. 若廣告圖片中有出現重要數字或文字（如「首付38萬」、「總價1288萬」、「近捷運G0」、「2-3房」），請務必納入 price_highlight、room_types 與訴求判斷。

回傳 JSON Schema：
{
  "is_taichung_project": boolean,
  "project_name": "建案名稱（優先抽真實案名，未明寫才填粉專名）",
  "developer": "建商或代銷名稱（未知則填 '未標示'）",
  "district": "台中行政區（例如 '北屯區'，未知填 '台中市'）",
  "zone": "重劃區或生活圈（例如 '機捷特區'、'十四期重劃區'，未知填 '一般市區'）",
  "primary_appeal": "主訴求（必須在標準清單內）",
  "secondary_appeals": ["次訴求1", "次訴求2"],
  "room_types": "房型與坪數（例如 '2-3房｜26-38坪'，未知填 '未標示'）",
  "price_highlight": "價格或付款亮點（例如 '首付 38 萬起'、'總價 1,288 萬起'，未提及填 '未公開價格'）",
  "cta_type": "名單表單 | 私訊洽詢 | 建案官網 | LINE官方帳號 | 預約賞屋 | 其他",
  "ai_summary": "30字以內的一句話行銷策略點評"
}`;

function guessImageMime(filePath, buf) {
  if (buf?.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      return 'image/webp';
    }
  }
  const ext = path.extname(filePath || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

async function fetchImageAsBase64(imageUrl) {
  if (!imageUrl) return null;
  try {
    // 支援已下載至本機 web/assets/creatives/ 的相對路徑圖片
    if (!/^https?:\/\//i.test(imageUrl)) {
      const cleaned = imageUrl.replace(/^\.?\//, '');
      const localPath = path.isAbsolute(imageUrl) ? imageUrl : path.resolve(WEB_DIR, cleaned);
      const buf = await fs.readFile(localPath);
      if (!buf.byteLength || buf.byteLength > 4 * 1024 * 1024) return null;
      return {
        mimeType: guessImageMime(localPath, buf),
        data: buf.toString('base64'),
      };
    }

    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.byteLength || buf.byteLength > 4 * 1024 * 1024) return null;
    return {
      mimeType: contentType.split(';')[0],
      data: buf.toString('base64'),
    };
  } catch {
    return null;
  }
}

/**
 * 免費關鍵字規則降級分析器（未設定 GEMINI_API_KEY 時使用）
 */
function fallbackRuleAnalyze(rawAd, options = {}) {
  const copyText = `${rawAd.ad_copy || ''} ${rawAd.link_title || ''} ${rawAd.link_description || ''}`;
  const text = `${rawAd.page_name || ''} ${copyText}`;
  const isTaichungProject = isStrictlyTaichungProject(rawAd, options);

  const district = inferTaichungDistrict(text);
  const zone = TAICHUNG_ZONES.find((z) => text.includes(z.replace('重劃區', '').replace('特區', ''))) || '一般市區';

  const ruleMap = [
    { label: '捷運', re: /(捷運|機捷|G\d|藍線|綠線|MRT)/i },
    { label: '高鐵/快道', re: /(高鐵|74號|74線|台74|交流道|國道)/ },
    { label: '公園綠地', re: /(公園|綠地|水岸|景觀|綠園道|森林|萬坪)/ },
    { label: '明星學區', re: /(學區|國小|國中|雙語|私校|薇閣|明道|仁美)/ },
    { label: '商圈機能', re: /(商圈|漢神|洲際|Costco|好市多|LaLaport|新光|大遠百|中友|百貨|機能)/i },
    { label: '總價優勢', re: /(總價|成家價|萬起|凹陷區|首購|親民|單價|字頭)/ },
    { label: '低付款', re: /(低首付|首付|訂簽|工程零付款|優付|月付|輕鬆付)/ },
    {
      label: '品牌建商',
      re: /(品牌建商|上市建商|上櫃建商|上市櫃|豪宅團隊|豪宅品牌|建築大師|國際大師|防水保固|結構保固|品牌力|深耕台中)/,
      copyOnly: true,
    },
    { label: '格局建材', re: /(格局|採光|雙衛|開窗|精裝|耐震|制震|建材|標配|平面車位|全熱交換)/ },
    { label: '早鳥/賞屋優惠', re: /(早鳥|賞屋禮|送家電|送裝潢|優惠|抽獎)/ },
    { label: '限量急迫感', re: /(倒數|最後|即將公開|熱銷|壓軸|限量|成屋)/ },
  ];

  const matched = ruleMap.filter((r) => r.re.test(r.copyOnly ? copyText : text)).map((r) => r.label);
  const primary = matched[0] || '格局建材';
  const secondary = matched.slice(1, 4);

  const priceMatch = copyText.match(/(?:總價|成家價|首付|訂簽|月付)[^\n，。！!]{1,14}/);
  const roomMatch = copyText.match(
    /[1-4]\s*[~～\-－–—至]\s*[2-4]\s*房|(?:大?[一二兩三四]房)|(?:\d{2}\s*[~～\-－–—]\s*\d{2}\s*坪)/
  );

  return {
    is_taichung_project: isTaichungProject,
    project_name: rawAd.page_name || '未命名建案',
    developer: '未標示',
    district,
    zone,
    primary_appeal: primary,
    secondary_appeals: secondary,
    room_types: roomMatch ? roomMatch[0].replace(/\s+/g, '') : '未標示',
    price_highlight: priceMatch ? priceMatch[0].trim() : '未公開價格',
    cta_type: text.includes('私訊') ? '私訊洽詢' : text.includes('LINE') ? 'LINE官方帳號' : '預約賞屋',
    ai_summary: `主打${primary}${secondary.length ? `與${secondary[0]}` : ''}的${district}建案廣告。`,
    ai_source: 'rule',
    used_image: false,
  };
}

function parseGeminiJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * 使用 Gemini Free API 分析單則廣告（排程模式支援 3.5-flash-lite → 3.1-flash-lite 免費額度自動備援切換）
 * @param {object} rawAd
 * @param {{ throwOnError?: boolean, verifiedPageIds?: Set<string>, trustedGeminiPageIds?: Set<string> }} [options]
 */
export async function analyzeAdWithGemini(rawAd, options = {}) {
  const { throwOnError = false, verifiedPageIds, trustedGeminiPageIds } = options;
  const checkOpts = verifiedPageIds ? { verifiedPageIds } : {};
  const trustedSet = trustedGeminiPageIds ?? verifiedPageIds;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    if (throwOnError) {
      throw new Error('找不到 GEMINI_API_KEY，請先確認 .env 設定');
    }
    return fallbackRuleAnalyze(rawAd, checkOpts);
  }

  const primaryModel = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const modelsToTry = throwOnError
    ? [primaryModel]
    : getModelChain().filter((m) => !exhaustedModels.has(m));

  // 在排程模式（throwOnError=false）下，若所有免費模型今日額度皆已用滿，立即回傳 quota_exhausted 避免重複撞 429
  if (!throwOnError && modelsToTry.length === 0) {
    return { ...fallbackRuleAnalyze(rawAd, checkOpts), quota_exhausted: true };
  }

  const pid = rawAd.page_id ? String(rawAd.page_id) : '';
  const isTrustedTaichungPage = Boolean(rawAd.from_watchlist || (pid && trustedSet?.has(pid)));

  try {
    if (!cachedAiClient || cachedAiKey !== apiKey) {
      const { GoogleGenAI } = await import('@google/genai');
      cachedAiClient = new GoogleGenAI({ apiKey });
      cachedAiKey = apiKey;
    }

    const trustedNote = isTrustedTaichungPage
      ? '備註：此粉專已確認為台中市建案粉專；若為極短前導/開箱文案未重複提及「台中」，只要沒有明確屬於外縣市、中古屋或非建案產業，is_taichung_project 請回傳 true。\n'
      : '';

    const parts = [
      {
        text: `${trustedNote}粉專名稱：${rawAd.page_name || ''}\n投放平台：${(rawAd.platforms || []).join(', ')}\n標題：${
          rawAd.link_title || ''
        }\n副標題：${rawAd.link_description || ''}\n廣告文案：\n${rawAd.ad_copy || '（無文字文案，請參考圖片）'}`,
      },
    ];

    const imgData = await fetchImageAsBase64(rawAd.image_url);
    if (imgData) {
      parts.push({ inlineData: imgData });
    }

    let response = null;
    let usedModel = modelsToTry[0];

    for (let i = 0; i < modelsToTry.length; i++) {
      const modelName = modelsToTry[i];
      try {
        response = await cachedAiClient.models.generateContent({
          model: modelName,
          contents: [{ role: 'user', parts }],
          config: {
            systemInstruction: SYSTEM_PROMPT,
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        });
        usedModel = modelName;
        break;
      } catch (err) {
        if (throwOnError) throw err;
        const msg = String(err?.message || '');
        const status = Number(err?.status || err?.code || 0);
        const isNotFound = status === 404 || /NOT_FOUND|no longer available/i.test(msg);

        if (isDailyQuotaError(err) || isNotFound) {
          exhaustedModels.add(modelName);
          const nextModel = modelsToTry[i + 1];
          if (nextModel) {
            console.warn(
              `[Gemini] 模型 ${modelName} ${
                isNotFound ? '目前無法使用' : '今日免費額度已用滿'
              }，自動切換備援模型 ${nextModel}（免費額度獨立計算）...`
            );
            continue;
          }
          console.warn(
            '[Gemini] 所有免費模型（' +
              getModelChain().join(' / ') +
              '）今日額度皆已用滿，本輪不再寫入未經 AI 審核的新廣告（16:00 重置後下次排程會自動補抓審核）。'
          );
          return { ...fallbackRuleAnalyze(rawAd, checkOpts), quota_exhausted: true };
        }

        console.warn(`[Gemini] 廣告 ${rawAd.ad_id} 分析失敗（${modelName}）:`, msg);
        return fallbackRuleAnalyze(rawAd, checkOpts);
      }
    }

    if (!response) {
      return { ...fallbackRuleAnalyze(rawAd, checkOpts), quota_exhausted: areAllGeminiModelsExhausted() };
    }

    const parsed = parseGeminiJson(response.text);
    const meta = response.usageMetadata || {};
    const promptTokens = Number(meta.promptTokenCount ?? 0);
    const outputTokens = Number(meta.candidatesTokenCount ?? 0);
    const thoughtTokens = Number(meta.thoughtsTokenCount ?? 0);
    const totalTokens = Number(meta.totalTokenCount ?? promptTokens + outputTokens + thoughtTokens);

    const primary = APPEAL_LABELS.includes(parsed.primary_appeal) ? parsed.primary_appeal : '格局建材';
    const secondary = [
      ...new Set(
        (Array.isArray(parsed.secondary_appeals) ? parsed.secondary_appeals : []).filter(
          (a) => APPEAL_LABELS.includes(a) && a !== primary
        )
      ),
    ].slice(0, 3);

    const rawDistrict = String(parsed.district || '').trim();
    let district = TAICHUNG_DISTRICTS.includes(rawDistrict) ? rawDistrict : '';
    if (!district) {
      const inferred = inferTaichungDistrict(
        `${rawDistrict} ${rawAd.page_name || ''} ${rawAd.ad_copy || ''} ${rawAd.link_title || ''}`
      );
      district = inferred || '台中市';
    }

    const ruleOk = isStrictlyTaichungProject(rawAd, checkOpts);
    // 僅對「已由 Gemini 驗證或手動指定」的台中建案粉專，保留極短前導/影片文案不被誤殺
    const isVeryShortTeaser = (rawAd.ad_copy || '').trim().length < 60 && !rawAd.link_title;
    const finalIsTaichung = ruleOk && (Boolean(parsed.is_taichung_project) || (isTrustedTaichungPage && isVeryShortTeaser));

    return {
      is_taichung_project: finalIsTaichung,
      project_name: (parsed.project_name || rawAd.page_name || '未命名建案').trim(),
      developer: (parsed.developer || '未標示').trim(),
      district,
      zone: (parsed.zone || '一般市區').trim(),
      primary_appeal: primary,
      secondary_appeals: secondary,
      room_types: (parsed.room_types || '未標示').trim(),
      price_highlight: (parsed.price_highlight || '未公開價格').trim(),
      cta_type: (parsed.cta_type || '預約賞屋').trim(),
      ai_summary: (parsed.ai_summary || '').trim(),
      ai_source: 'gemini',
      ai_model: usedModel,
      used_image: Boolean(imgData),
      usage: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: outputTokens,
        thoughtsTokenCount: thoughtTokens,
        totalTokenCount: totalTokens,
      },
    };
  } catch (err) {
    if (throwOnError) throw err;
    console.warn(`[Gemini] 廣告 ${rawAd.ad_id} 分析失敗:`, String(err?.message || ''));
    return fallbackRuleAnalyze(rawAd, checkOpts);
  }
}
