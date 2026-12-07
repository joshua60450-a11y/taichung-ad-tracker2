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

// 嚴格的「台中市市話」格式（必須有 04 後接空格/括號/橫線，加上 2 或 3 開頭的 7~8 碼，絕不誤判日期或數字）
const TAICHUNG_PHONE_RE = /(?:^|[^\d])(?:\(04\)|04[\s\-－]+)[23]\d{2,3}[\s\-－]?\d{4}(?!\d)/;

// 外縣市市話區碼（02 雙北、03 桃竹宜花、037 苗栗、04-7/8 彰化、049 南投、05 雲嘉、06 台南、07 高雄、08 屏東、089 台東）
const OTHER_PHONE_RE =
  /(?:^|[^\d])(?:(?:\((?:02|03|037|049|05|06|07|08|089)\)|(?:02|03|037|049|05|06|07|08|089)[\s\-－]+)\d{3,4}[\s\-－]?\d{3,4}|(?:\(04\)|04[\s\-－]+)[78]\d{2,3}[\s\-－]?\d{3,4})(?!\d)/;

// 明確屬於「台中市獨有」的行政區、地標、重劃區（全部剔除易與外縣市撞名的裸字）
const TAICHUNG_EXCLUSIVE_RE =
  /(台中市|臺中市|台中|臺中|北屯|西屯|南屯|烏日|大里|潭子|沙鹿|梧棲|豐原|葫蘆墩|龍井|霧峰|神岡|后里|大甲|外埔|石岡|東勢|新社|大肚|太平區|台中太平|太平新光|清水區|台中清水|大雅區|台中大雅|水湳|單元十二|單元二|單元三|單元八|單元五|漢神洲際|洲際棒球場|台中港|北屯總站|中友百貨|中友旁|一中商圈|逢甲|草悟道|勤美|科博館|國圖館|國資圖|中興大學|興大康橋|興大生活圈|興大附中|興大特區|大慶站|豐樂公園|松竹站|舊社站|南興公園|台中中央公園|秋紅谷|台中國家歌劇院|台灣大道|臺灣大道|文心路|崇德路|公益路|市政路|五權西路|向上路|太原路|旱溪|大坑|嶺東|東海商圈|中國醫|台74|74快速|74號道|中科特區|廓子|新光重劃|市醫特區|康橋水岸|(?:七期|八期|十二期|十三期|十四期)(?:重劃|市政|核心|特區|新案|生活圈|公園|門牌))/i;

// 明確屬於「外縣市」的縣市、行政區與熱門重劃區（涵蓋全台灣非台中推案熱區）
const OTHER_CITY_RE =
  /(台北|臺北|新北|基隆|桃園|中壢|青埔|海華|八德|龜山|蘆竹|楊梅|龍潭|平鎮|大園|觀音|新屋|大溪|過嶺|小檜溪|中路特區|藝文特區|經國特區|草漯|客運園區|\bA(?:7|10|17|18|19|20|21|22)\b|A(?:7|10|17|18|19|20|21|22)機捷|機捷A\d|林口|淡水|淡海|板橋|三重|新莊|中和|永和|土城|汐止|樹林|三峽|五股|新店|央北|江翠|二重|塭仔圳|頭前|副都心|洲子洋|北大特區|鳳鳴|安坑|內湖|南港|松山區|士林|北投|文山|萬華|新竹|竹北|竹東|香山|竹科|關埔|新豐|湖口|芎林|寶山|新埔|苗栗|竹南|頭份|後龍|苑裡|通霄|彰化|員林|鹿港|和美|溪湖|二林|田中|北斗|花壇|大村|秀水|伸港|福興|埔心|永靖|社頭|南投|草屯|埔里|竹山|名間|中興新村|雲林|斗六|虎尾|斗南|北港|西螺|嘉義|太保|朴子|民雄|水上|湖子內|台南|臺南|永康|安平|安南|善化|新市|歸仁|仁德|新營|佳里|麻豆|南科|平實|九份子|舉喜|水交社|鹽行|東橋|大橋|高雄|左營|楠梓|鼓山|鳳山|三民|苓雅|前鎮|橋頭|仁武|小港|岡山|路竹|大寮|林園|鳥松|梓官|農16|農十六|亞灣|亞洲新灣區|高雄大學|高大特區|中都|屏東|潮州|東港|宜蘭|羅東|礁溪|頭城|冬山|花蓮|吉安|台東|臺東|澎湖|金門)/i;

// 外縣市正式縣市名（出現在地址或標題時直接排除）
const OTHER_CITY_FORMAL_RE =
  /(台北市|臺北市|新北市|基隆市|桃園市|新竹市|新竹縣|苗栗縣|苗栗市|彰化縣|彰化市|南投縣|南投市|雲林縣|嘉義市|嘉義縣|台南市|臺南市|高雄市|屏東縣|屏東市|宜蘭縣|宜蘭市|花蓮縣|花蓮市|台東縣|臺東縣)/;

// 明確屬於「非新建案」的產業排除詞（房仲、裝潢、身心靈、宗教、課程、醫美、餐飲等）
const NON_PROJECT_RE =
  /(中古屋|二手屋|房仲|永慶|信義房屋|台灣房屋|住商不動產|中信房屋|21世紀|租屋|套房出租|包租代管|窗簾|家具|沙發|床墊|搬家|冷氣清洗|洗衣機清洗|室內設計|裝潢統包|油漆|水電|廚具|衛浴改裝|系統櫃|地板施工|採光罩|鐵皮屋|貸款代辦|二胎|法拍屋|身心靈|能量屋|佛教|密宗|奇蹟課程|靈性|占卜|塔羅|算命|紫微|命理|神明|梵唱|法會|法師|水晶手鍊|開運招財|財寶福袋|醫美|微整形|牙醫|植牙|中醫診所|補習班|健身房|瑜伽教室|美容美甲)/;

// 建案 / 預售屋 / 新成屋正向特徵（移除立即預約、線上預約、早鳥、公開等跨產業通用詞）
const REAL_ESTATE_PROJECT_RE =
  /(建案|預售|新成屋|成屋|賞屋|預約賞屋|預約鑑賞|接待中心|接待會館|禮賓專線|貴賓專線|鑑賞專線|首付|訂簽|工程零付款|重劃區|建商|建設|完銷|純住宅|住宅大樓|好宅|豪宅|精品宅|坪效|公設|[1-4]房|\d{2}[~～\-－]\d{2}坪|地坪|建坪|透天|別墅|成家價|開案|潛銷|限量戶|廣告戶|交屋|新案|戶型|平面車位|基地位置|幸福基地)/;

/**
 * 零漏洞嚴格驗證是否為「台中市建案」（可供抓取後與 npm run clean 共用）
 */
export function isStrictlyTaichungProject(adLike) {
  const headerText = [adLike.page_name, adLike.project_name, adLike.link_title].filter(Boolean).join(' ');
  const fullText = [headerText, adLike.ad_copy, adLike.link_description].filter(Boolean).join(' ');

  // 1. 排除非新建案產業（房仲、窗簾、家具、裝潢、身心靈宗教等）— 連必抓/展開粉專也一樣把關
  if (NON_PROJECT_RE.test(fullText)) return false;

  const hasTaichungPhone = TAICHUNG_PHONE_RE.test(fullText);
  const hasOtherPhone = OTHER_PHONE_RE.test(fullText);

  // 2. 外縣市電話區碼一票否決（即使全國建商/房產媒體粉專投台北或高雄案，也一律擋掉）
  if (hasOtherPhone && !hasTaichungPhone) return false;

  // 3. 粉專名或主標題直接寫外縣市/外縣市重劃區直接排除
  if (OTHER_CITY_RE.test(headerText) && !/(台中|臺中)/.test(headerText)) return false;

  // 4. 內文出現外縣市正式縣市名且沒有「台中市/臺中市」與台中市話，直接排除
  if (OTHER_CITY_FORMAL_RE.test(fullText) && !/(台中市|臺中市)/.test(fullText) && !hasTaichungPhone) return false;

  // 5. 內文出現外縣市地名/重劃區（例如「員林」「青埔」「竹北」），
  //    但若是真實台中建案順口提到「高鐵到台北 / 台北設計團隊」，只要同時具備台中市話或明確台中獨有行政區/重劃區，就不誤殺！
  const hasExplicitTaichungArea =
    /(北屯|西屯|南屯|烏日|大里|潭子|沙鹿|梧棲|豐原|葫蘆墩|龍井|霧峰|神岡|后里|大甲|大肚|太平區|清水區|大雅區|水湳|十四期|十三期|單元十二|單元二|台中市|臺中市)/.test(
      fullText
    );
  if (OTHER_CITY_RE.test(fullText) && !hasTaichungPhone && !hasExplicitTaichungArea) {
    return false;
  }

  // 6. 指定必抓粉專（使用者手動加入 WATCHLIST_PAGES）允許短文案不重複寫台中與建案詞
  if (adLike.from_watchlist) return true;

  // 7. 已驗證的台中建案粉專自動展開：允許不重複寫「台中」，但仍必須具備建案正向特徵（避免誤入非建案粉專被整頁展開！）
  if (adLike.from_verified_page) {
    return REAL_ESTATE_PROJECT_RE.test(fullText);
  }

  // 8. 一般關鍵字抓到的廣告：必須同時具備「明確台中訊號」與「建案正向特徵」
  if (!TAICHUNG_EXCLUSIVE_RE.test(fullText) && !hasTaichungPhone) return false;

  return REAL_ESTATE_PROJECT_RE.test(fullText);
}

/**
 * 智慧行政區推斷（先比對具體三字區名與重劃區地標，避免「北區」搶先誤判「北屯區」或「大安」誤判）
 */
const ZONE_TO_DISTRICT = [
  { re: /(機捷特區|十四期|單元十二|北屯總站|松竹站|舊社站|市醫特區|漢神洲際|洲際棒球場|廓子)/, district: '北屯區' },
  { re: /(水湳|七期|十二期|逢甲|秋紅谷|歌劇院|中科特區)/, district: '西屯區' },
  { re: /(十三期|單元二|單元三|單元五|八期|豐樂公園|文心森林)/, district: '南屯區' },
  { re: /(烏日高鐵|高鐵特區|高鐵娛樂城)/, district: '烏日區' },
  { re: /(台中港|三井\s*Outlet)/i, district: '梧棲區' },
  { re: /(新光重劃|樹孝商圈)/, district: '太平區' },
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
1. is_taichung_project：
   - **只有**當建案基地明確位於「台中市」且屬於「新建案 / 預售屋 / 新成屋 / 建商代銷推案」時才為 true。
   - **嚴格排除**任何其他縣市（如雙北、桃園青埔/A7/A20、新竹竹北、苗栗頭份竹南、彰化員林、南投草屯、雲林嘉義、台南南科/安平、高雄左營/楠梓等），即使它們文案寫「15分鐘到台中高鐵」也必須是 false！
   - **嚴格排除**中古屋房仲、租屋、窗簾、家具、室內設計裝潢、貸款等非建案廣告。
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
function fallbackRuleAnalyze(rawAd) {
  const copyText = `${rawAd.ad_copy || ''} ${rawAd.link_title || ''} ${rawAd.link_description || ''}`;
  const text = `${rawAd.page_name || ''} ${copyText}`;
  const isTaichungProject = isStrictlyTaichungProject(rawAd);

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
  const roomMatch = copyText.match(/[1-4][~～\-－至][2-4]房|(?:\d{2}[~～\-－]\d{2}坪)/);

  return {
    is_taichung_project: isTaichungProject,
    project_name: rawAd.page_name || '未命名建案',
    developer: '未標示',
    district,
    zone,
    primary_appeal: primary,
    secondary_appeals: secondary,
    room_types: roomMatch ? roomMatch[0] : '未標示',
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
 * 使用 Gemini Free API 分析單則廣告
 * @param {object} rawAd
 * @param {{ throwOnError?: boolean }} [options]
 */
export async function analyzeAdWithGemini(rawAd, options = {}) {
  const { throwOnError = false } = options;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    if (throwOnError) {
      throw new Error('找不到 GEMINI_API_KEY，請先確認 .env 設定');
    }
    return fallbackRuleAnalyze(rawAd);
  }

  try {
    if (!cachedAiClient || cachedAiKey !== apiKey) {
      const { GoogleGenAI } = await import('@google/genai');
      cachedAiClient = new GoogleGenAI({ apiKey });
      cachedAiKey = apiKey;
    }

    const parts = [
      {
        text: `粉專名稱：${rawAd.page_name || ''}\n投放平台：${(rawAd.platforms || []).join(', ')}\n標題：${
          rawAd.link_title || ''
        }\n副標題：${rawAd.link_description || ''}\n廣告文案：\n${rawAd.ad_copy || '（無文字文案，請參考圖片）'}`,
      },
    ];

    const imgData = await fetchImageAsBase64(rawAd.image_url);
    if (imgData) {
      parts.push({ inlineData: imgData });
    }

    const modelName = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
    const response = await cachedAiClient.models.generateContent({
      model: modelName,
      contents: [{ role: 'user', parts }],
      config: {
        systemInstruction: SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    });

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

    return {
      is_taichung_project: Boolean(parsed.is_taichung_project) && isStrictlyTaichungProject(rawAd),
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
      ai_model: modelName,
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
    console.warn(`[Gemini] 廣告 ${rawAd.ad_id} 分析失敗，切換規則分類:`, err.message);
    return fallbackRuleAnalyze(rawAd);
  }
}
