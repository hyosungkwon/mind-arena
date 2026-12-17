/* ==========================================================================
   views/online.js — 온라인 방 (실시간 대전)
   #/online            방 만들기 · 코드로 입장 · 온라인 랭킹
   #/room/:code        대기실 (호스트: 게임·설정 선택 / 게스트: 준비)
   ========================================================================== */

import {
  SEAT_ORDER,
  nickname, setNickname, createRoom, joinRoom, joinAsSpectator, resumeRoom, resumeRoomDetailed, roomExists, normalizeCode,
  currentSession, patchMeta, startGame, backToLobby, closeRoom, settingsOf, inviteLink,
  fetchLeaderboard, fetchPublicRooms, playerId, closeSession, clearSavedRoomSession,
} from '../core/net.js';
import {
  STAKES, START_POINTS, MIN_STAKE, REFILL_AMOUNT,
  cachedWallet, loadWallet, refillDailyWallet, verifyStakeBalances, verifyMultiStakeBalances, canRefill, formatPoints, formatCoins, formatGems,
} from '../core/wallet.js';
import {
  cachedSeason, cachedMySeason, loadCurrentSeason, loadMySeason,
  fetchSeasonLeaderboard, daysLeftLabel, tierOf, nextTierOf,
} from '../core/season.js';
import { MATCH_DEFAULTS, matchPrefs, loadState, favoriteIds } from '../core/store.js';
import { headToHead } from '../core/stats.js';
import { GAMES, getGame, gameTitle, playerBucket, APP_VERSION } from '../data.js';
import { esc, toast, icons, openModal } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { openShareCardModal } from '../core/share.js';
import { myAvatar, avatarForBot, normalizeAvatar, renderAvatarSVG } from '../core/avatar.js';
import { mountGameSocial } from '../core/social.js';

const PLAYABLE_ONLINE = ['blackwhite', 'blackwhite2', 'secretnumber', 'indianpoker', 'indianholdem', 'gradation', 'formula', 'memorymaze', 'doubleplan', 'mineforget', 'lovewins', 'colorlink', 'twosidepoker', 'gyeolhap', 'samepicture', 'mathpuzzle', 'twelve', 'betrps', 'monorail', 'quattro', 'minority', 'yut', 'society', 'memento', 'wallgo', 'minusauction', 'gemauction', 'auctionbingo', 'constellation', 'fakederby', 'spymafia', 'virusgame', 'rulerace', 'corruptcops', 'pointgomoku', 'cardjangki', 'yuttactics', 'betblackwhite', 'secretprop', 'formulahighlow', 'russianroulette', 'heavy13', 'stormmarket', 'minershare', 'feastfamine', 'investdonate', 'zombietag', 'identityswap', 'loyalists', 'monsterrace', 'numberjangki', 'mancala', 'seedpoker', 'mysteryexchange', 'mysterysign', 'garnetthief', 'hiddenword', 'hitstay', 'piggybank', 'sniperholdem', 'minusone', 'foodchain', 'wallgo2', 'chainauction', 'suspicionbet', 'elevator', 'erclinic'];

const SEAT_SYM = { A: '●', B: '▲', C: '■', D: '◆', E: '★', F: '⬢', G: '✦', H: '❖' };
const BOT_LABEL = { B: 'AI 베타', C: 'AI 감마', D: 'AI 델타', E: 'AI 엡실론', F: 'AI 제타', G: 'AI 에타', H: 'AI 세타' };

const TIMER_OPTS = [[0, '무제한'], [15, '15초'], [30, '30초'], [60, '60초']];

export const SETTING_SCHEMA = {
  blackwhite: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
    { k: 'reveal', label: '상대 숫자 공개', opts: [[false, '끝까지 비공개'], [true, '매 라운드 공개']] },
  ],
  blackwhite2: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  secretnumber: [
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [30, '30초'], [60, '60초'], [120, '120초']] },
  ],
  indianpoker: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
    { k: 'chips', label: '시작 칩', opts: [[10, '10칩'], [20, '20칩'], [30, '30칩']] },
    { k: 'end', label: '종료 조건', opts: [['rounds', '10라운드'], ['chips', '칩 소진까지']] },
  ],
  indianholdem: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
    { k: 'chips', label: '시작 칩', opts: [[10, '10칩'], [20, '20칩'], [30, '30칩']] },
  ],
  gradation: [
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  formula: [
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [30, '30초'], [60, '60초'], [90, '90초']] },
  ],
  memorymaze: [
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  doubleplan: [
    { k: 'sets', label: '세트 수', opts: [[3, '3세트 (15R)'], [6, '6세트 (30R)']] },
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  mineforget: [
    { k: 'turns', label: '탐색 턴 상한', opts: [[40, '40턴 (빠름)'], [60, '60턴 (정통)']] },
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  lovewins: [
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [35, '35칩']] },
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  colorlink: [
    { k: 'size', label: '보드 크기', opts: [[6, '6×6 (최소 4칸)'], [7, '7×7 (최소 5칸)']] },
    { k: 'wins', label: '승리 조건', opts: [[2, '먼저 2승 (3판)'], [3, '먼저 3승 (5판)']] },
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [30, '30초'], [60, '60초'], [90, '90초']] },
  ],
  twosidepoker: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
    { k: 'chips', label: '시작 칩', opts: [[10, '10칩'], [20, '20칩'], [30, '30칩']] },
  ],
  gyeolhap: [
    { k: 'turnSec', label: '매 턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
    { k: 'boards', label: '판 수', opts: [[2, '2판'], [3, '3판'], [4, '4판']] },
  ],
  samepicture: [
    { k: 'turnSec', label: '매 턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [30, '30초'], [45, '45초']] },
    { k: 'size', label: '타일 수', opts: [[16, '보통 · 8쌍'], [20, '어려움 · 10쌍']] },
  ],
  mathpuzzle: [
    { k: 'tiles', label: '숫자 타일', opts: [[4, '4개'], [5, '5개'], [6, '6개']] },
    { k: 'rounds', label: '라운드', opts: [[6, '6라운드'], [8, '8라운드'], [10, '10라운드']] },
    { k: 'timer', label: '라운드 제한시간', opts: [[60, '60초'], [90, '90초'], [120, '120초']] },
  ],
  twelve: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  betrps: [
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
    { k: 'chips', label: '시작 칩', opts: [[10, '10칩'], [15, '15칩'], [20, '20칩']] },
  ],
  monorail: [
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [30, '30초'], [45, '45초'], [60, '60초']] },
  ],
  quattro: [
    { k: 'seats', label: '참여 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인']] },
    { k: 'boardMode', label: '보드 규칙', opts: [['free', '자유 4목 (7×7)'], ['gravity', '중력 4목 (7×6)']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  minority: [
    { k: 'seats', label: '참여 인원', opts: [[5, '5인'], [6, '6인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '투표 제한시간', opts: [[0, '무제한'], [15, '15초'], [30, '30초'], [45, '45초']] },
  ],
  yut: [
    { k: 'seats', label: '참여 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인']] },
    { k: 'tokens', label: '인당 말 개수', opts: [[2, '2개 (빠름)'], [3, '3개']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  society: [
    { k: 'seats', label: '참여 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드', opts: [[4, '4라운드'], [5, '5라운드'], [6, '6라운드']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  memento: [
    { k: 'gridSize', label: '보드 크기', opts: [[4, '4×4 보통'], [5, '5×5 어려움']] },
    { k: 'rounds', label: '라운드', opts: [[4, '4라운드'], [5, '5라운드'], [6, '6라운드']] },
    { k: 'memMs', label: '암기 시간', opts: [[2500, '2.5초'], [3500, '3.5초'], [4500, '4.5초']] },
  ],
  wallgo: [
    { k: 'seats', label: '참여 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인']] },
    { k: 'size', label: '보드 크기', opts: [[5, '5×5 (빠름)'], [7, '7×7 (정통)']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  minusauction: [
    { k: 'seats', label: '참여 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인']] },
    { k: 'deckSize', label: '경매 카드 수', opts: [[16, '16장 (빠름)'], [24, '24장 (정통)']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '매 턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [45, '45초']] },
  ],
  gemauction: [
    { k: 'seats', label: '참여 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인']] },
    { k: 'rounds', label: '라운드 수', opts: [[6, '6라운드'], [8, '8라운드'], [10, '10라운드']] },
    { k: 'gold', label: '시작 자금', opts: [[80, '80G'], [100, '100G'], [120, '120G']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '입찰 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  auctionbingo: [
    { k: 'seats', label: '참여 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인']] },
    { k: 'targetLines', label: '목표 빙고', opts: [[2, '2줄 선달성'], [3, '3줄 선달성']] },
    { k: 'coins', label: '시작 코인', opts: [[50, '50C'], [70, '70C'], [90, '90C']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '입찰 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  constellation: [
    { k: 'seats', label: '참여 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'sets', label: '진행 세트', opts: [[1, '1세트 (5R)'], [2, '2세트 (10R)']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [45, '45초']] },
  ],
  fakederby: [
    { k: 'seats', label: '참여 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'races', label: '경주 수', opts: [[3, '3경주'], [4, '4경주'], [5, '5경주']] },
    { k: 'chips', label: '시작 칩', opts: [[40, '40칩'], [60, '60칩'], [80, '80칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '베팅 제한시간', opts: [[0, '무제한'], [20, '20초'], [35, '35초'], [60, '60초']] },
  ],
  spymafia: [
    { k: 'seats', label: '참여 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '단계 제한시간', opts: [[0, '무제한'], [20, '20초'], [35, '35초'], [60, '60초']] },
  ],
  virusgame: [
    { k: 'seats', label: '참여 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '행동 제한시간', opts: [[0, '무제한'], [20, '20초'], [35, '35초'], [60, '60초']] },
  ],
  rulerace: [
    { k: 'seats', label: '참여 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'goal', label: '결승선 거리', opts: [[20, '20칸'], [24, '24칸'], [30, '30칸']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [45, '45초']] },
  ],
  corruptcops: [
    { k: 'seats', label: '참여 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '작전 제한시간', opts: [[0, '무제한'], [20, '20초'], [35, '35초'], [60, '60초']] },
  ],
  pointgomoku: [
    { k: 'pts', label: '시작 포인트', opts: [[80, '80P'], [100, '100P'], [120, '120P']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  cardjangki: [
    { k: 'rounds', label: '최대 라운드', opts: [[6, '6R'], [8, '8R'], [10, '10R']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  yuttactics: [
    { k: 'tokens', label: '완주 말 수', opts: [[2, '2개'], [3, '3개']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  betblackwhite: [
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [30, '30칩'], [40, '40칩']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  secretprop: [
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [7, '7R'], [9, '9R']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  formulahighlow: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[30, '30칩'], [40, '40칩'], [50, '50칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  russianroulette: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인']] },
    { k: 'lives', label: '시작 라이프', opts: [[2, '2칸'], [3, '3칸']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  heavy13: [
    { k: 'seats', label: '참가 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'lives', label: '시작 라이프', opts: [[2, '2칸'], [3, '3칸']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  stormmarket: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '거래 제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  minershare: [
    { k: 'seats', label: '참가 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  feastfamine: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  investdonate: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  zombietag: [
    { k: 'seats', label: '참가 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[3, '3R'], [4, '4R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  identityswap: [
    { k: 'seats', label: '참가 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[3, '3R'], [4, '4R'], [5, '5R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  loyalists: [
    { k: 'seats', label: '참가 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [35, '35초'], [50, '50초']] },
  ],
  monsterrace: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  numberjangki: [
    { k: 'turns', label: '최대 턴', opts: [[40, '40턴'], [60, '60턴'], [80, '80턴']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  mancala: [
    { k: 'perPit', label: '초기 구슬', opts: [[3, '구멍당 3개 (빠름)'], [4, '구멍당 4개 (정통)']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  seedpoker: [
    { k: 'seats', label: '참가 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [25, '25칩'], [35, '35칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  mysteryexchange: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '거래 제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  mysterysign: [
    { k: 'wins', label: '승리 조건', opts: [[2, '먼저 2승'], [3, '먼저 3승']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [25, '25초'], [40, '40초'], [60, '60초']] },
  ],
  garnetthief: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  hiddenword: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[2, '2R'], [3, '3R'], [4, '4R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '탐색 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  hitstay: [
    { k: 'seats', label: '참가 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [30, '30칩'], [40, '40칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  piggybank: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인']] },
    { k: 'lives', label: '시작 목숨', opts: [[2, '2목숨'], [3, '3목숨']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '턴 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  sniperholdem: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [30, '30칩'], [40, '40칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '베팅 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  minusone: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R'], [8, '8R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  foodchain: [
    { k: 'seats', label: '참가 인원', opts: [[5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '이동 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  wallgo2: [
    { k: 'size', label: '보드 크기', opts: [[5, '5×5 (벽 7)'], [7, '7×7 (벽 10)']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '매 턴 제한시간', opts: TIMER_OPTS },
  ],
  chainauction: [
    { k: 'seats', label: '참가 인원', opts: [[4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [30, '30칩'], [40, '40칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '입찰 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  suspicionbet: [
    { k: 'seats', label: '참가 인원', opts: [[2, '2인'], [3, '3인'], [4, '4인'], [5, '5인'], [6, '6인']] },
    { k: 'rounds', label: '라운드 수', opts: [[4, '4R'], [5, '5R'], [6, '6R']] },
    { k: 'chips', label: '시작 칩', opts: [[20, '20칩'], [30, '30칩'], [40, '40칩']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '베팅 제한시간', opts: [[0, '무제한'], [20, '20초'], [30, '30초'], [45, '45초']] },
  ],
  elevator: [
    { k: 'seats', label: '참가 인원', opts: [[3, '3인'], [4, '4인'], [5, '5인'], [6, '6인'], [7, '7인'], [8, '8인']] },
    { k: 'fillAi', label: '빈 좌석 처리', opts: [[true, 'AI 봇 채우기'], [false, '사람만 대결']] },
    { k: 'timer', label: '선택 제한시간', opts: [[0, '무제한'], [15, '15초'], [25, '25초'], [40, '40초']] },
  ],
  erclinic: [
    { k: 'diff', label: '교대 난이도', opts: [['intern', '🌱 인턴'], ['specialist', '⚔️ 전문의'], ['chief', '🔥 응급실장']] },
  ],
};

function defaultsFor(gameId) {
  return { ...(MATCH_DEFAULTS[gameId] || {}) };
}

function storedSettings(gameId) {
  try { return { ...defaultsFor(gameId), ...matchPrefs(gameId) }; } catch { return defaultsFor(gameId); }
}

function mergeSettings(gameId, raw) {
  return { ...defaultsFor(gameId), ...(raw || {}) };
}

function gameName(id) {
  const g = getGame(id);
  return g ? gameTitle(g) : id;
}

/* ======================================================================
   #/online — 온라인 허브
   ====================================================================== */
export function renderOnline(root, params, ctx) {
  const invite = normalizeCode(params.get('room') || '');
  const preGame = params.get('game') || '';
  const preGameInfo = preGame ? getGame(preGame) : null;
  let name = nickname() || loadState().players.me || '';
  let wallet = cachedWallet();
  let season = cachedSeason();
  let mySeason = cachedMySeason(season.id);
  let rankMode = 'season'; // 'season' | 'all'
  let isPublicRoom = true;
  let destroyed = false;

  function walletHTML(w, s, ms) {
    const refillable = canRefill(w);
    const low = (w.balance || 0) < MIN_STAKE;
    const tier = tierOf(ms.peak || ms.points);
    const nxt = nextTierOf(ms.peak || ms.points);
    return `<div class="wallet-card" id="on-wallet">
      <div class="wc-top">
        <span class="wc-k">내 포인트 · ${esc(s.name)} ${esc(daysLeftLabel(s))}</span>
        <span class="wc-peak">최고 보유 ${formatPoints(w.peak || START_POINTS)}</span>
      </div>
      <div class="wc-main">
        <b class="wc-bal">${formatPoints(w.balance)}</b>
        ${refillable
          ? `<button class="btn btn-gold btn-sm" data-act="refill" type="button">무료 리필 +${REFILL_AMOUNT}P</button>`
          : `<span class="wc-tier ${tier.cls}">${tier.ico} ${esc(tier.name)}</span>`}
      </div>
      <div class="wc-season-row">
        <span>시즌 <b>${formatPoints(ms.points)}</b></span>
        <span>🪙 <b>${formatCoins(w.coins)}</b></span>
        <span>💎 <b>${formatGems(w.gems)}</b></span>
        <button class="wc-share-btn" data-act="share-card" type="button">🎴 카드 공유</button>
      </div>
      <p class="wc-note"><b>대전 포인트(P)</b>는 온라인 참가 포인트·랭킹 전용(현금 판매 불가), <b>아레나 코인(🪙 C)</b>은 아바타·의상 상점 전용으로 분리되어 있습니다. 잔액 50P 미만 시 1일 1회 100P 무료 리필.</p>
    </div>`;
  }

  root.innerHTML = `
    <section class="online-hero">
      <h1 class="oh-title">온라인 방</h1>
      <p class="oh-sub"><b>${esc(season.name)} (${esc(daysLeftLabel(season))})</b> · 6자리 코드나 초대 링크로 친구와 실시간 대전.</p>
    </section>

    ${walletHTML(wallet, season, mySeason)}

    <div class="on-card">
      <div class="on-field">
        <label for="on-nick">내 닉네임</label>
        <input class="input" id="on-nick" maxlength="10" value="${esc(name)}" placeholder="닉네임 (최대 10자)">
      </div>

      <div class="on-field">
        <label>방 공개 설정</label>
        <div class="seg" role="group" aria-label="방 공개 여부">
          <button type="button" data-pubopt="1" class="is-active gold">🌐 공개 방 (목록 노출)</button>
          <button type="button" data-pubopt="0">🔒 비공개 코드방</button>
        </div>
      </div>

      <button class="btn btn-gold btn-block btn-lg" data-act="create" type="button">방 만들기</button>
      ${preGameInfo ? `<p class="on-note">시작할 게임: <b>${esc(preGameInfo.name)}</b> — 방을 만들면 이 게임으로 열립니다.</p>` : ''}

      <div class="on-or"><span>또는</span></div>

      <div class="on-join">
        <input class="input code-input" id="on-code" inputmode="text" autocapitalize="characters"
          maxlength="6" placeholder="방 코드 6자리" value="${esc(invite)}" aria-label="방 코드">
        <button class="btn" data-act="join" type="button">입장</button>
      </div>
      <p class="on-note">초대 링크를 받았다면 링크를 그대로 열면 코드가 채워집니다. 진행 중이거나 가득 찬 방은 <b>관전</b>할 수 있습니다.</p>
    </div>

    ${invite ? `<div class="on-invite">
      <span class="oi-k">초대 코드</span>
      <b class="oi-code">${esc(invite)}</b>
      <button class="btn btn-gold btn-sm" data-act="join" type="button">이 방으로 입장</button>
    </div>` : ''}

    <div class="section-head">
      <h2>열린 공개 방</h2>
      <button type="button" class="pub-refresh-btn" data-act="refresh-pub">↻ 새로고침</button>
    </div>
    <div id="on-pub-rooms" class="pub-rooms-box"><div class="rank-empty">열린 방을 찾는 중…</div></div>

    <div class="section-head">
      <h2 id="on-rank-title">${esc(season.name)} 랭킹</h2>
      <div class="rank-toggle">
        <button type="button" data-rmode="season" class="is-active">시즌</button>
        <button type="button" data-rmode="all">전체 포인트</button>
      </div>
    </div>
    <div id="on-rank" class="rank-box"><div class="rank-empty">불러오는 중…</div></div>

    <div class="lobby-note">
      온라인 대전은 Firebase 실시간 데이터베이스로 동기화됩니다. 방 코드를 아는 사람만 들어올 수 있고,
      대전 결과와 포인트 정산은 시즌 랭킹과 전체 포인트 랭킹에 함께 반영됩니다.
      <span class="ver">MIND ARENA v${APP_VERSION} · ${esc(season.name)} · 비현금 게임 포인트</span>
    </div>
  `;

  function paintWallet() {
    if (destroyed) return;
    const host = root.querySelector('#on-wallet');
    if (host) host.outerHTML = walletHTML(wallet, season, mySeason);
  }

  function paintRank() {
    if (destroyed) return;
    const titleEl = root.querySelector('#on-rank-title');
    if (titleEl) titleEl.textContent = rankMode === 'season' ? `${season.name} 랭킹` : '전체 포인트 랭킹';
    root.querySelectorAll('[data-rmode]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.rmode === rankMode);
    });
    renderRankList(root.querySelector('#on-rank'), 8, rankMode, season.id);
  }

  loadWallet(playerId(), name).then((w) => {
    wallet = w;
    paintWallet();
  }).catch(() => {});
  loadCurrentSeason().then(async (s) => {
    if (destroyed) return;
    season = s;
    const ey = root.querySelector('.online-hero .eyebrow');
    if (ey) ey.textContent = `ONLINE · ${season.name} (${daysLeftLabel(season)})`;
    mySeason = await loadMySeason(playerId(), season);
    if (destroyed) return;
    paintWallet();
    if (rankMode === 'season') paintRank();
  }).catch(() => {});

  const nickEl = root.querySelector('#on-nick');
  const codeEl = root.querySelector('#on-code');

  function readName() {
    const v = (nickEl.value || '').trim();
    const saved = setNickname(v || '플레이어');
    nickEl.value = saved;
    return saved;
  }

  async function doRefill() {
    sfx.tap();
    const res = await refillDailyWallet(playerId());
    wallet = res.wallet;
    paintWallet();
    if (res.ok) {
      sfx.point();
      toast(`+${REFILL_AMOUNT}P 무료 리필 완료! (잔액 ${formatPoints(wallet.balance)})`, 2200);
    } else if (res.reason === 'already') {
      toast('오늘은 이미 무료 리필을 받았습니다 (내일 자정 이후 가능)', 2200);
    } else if (res.reason === 'enough') {
      toast(`잔액이 ${MIN_STAKE}P 이상이라 리필이 필요하지 않습니다`, 2000);
    } else {
      toast('리필하지 못했습니다. 연결을 확인해 주세요', 2200);
    }
  }

  async function paintPublicRooms() {
    if (destroyed) return;
    const host = root.querySelector('#on-pub-rooms');
    if (!host) return;
    const list = await fetchPublicRooms(16);
    if (destroyed) return;
    if (!list.length) {
      host.innerHTML = `<div class="rank-empty">지금 열린 공개 방이 없습니다.<br>위에서 <b>공개 방</b>을 만들어 첫 대전을 열어 보세요!</div>`;
      return;
    }
    const me = playerId();
    host.innerHTML = `<div class="pub-room-list">
      ${list.map((r) => {
        const isPlaying = r.status === 'playing';
        const isEnded = r.status === 'ended';
        const isFull = (r.onlineCount || 1) >= (r.maxSeats || 2);
        const isMine = r.hostPid && r.hostPid === me;
        const canJoin = !isMine && !isPlaying && !isFull && !isEnded;
        const stakeTxt = r.stake > 0 ? `${formatPoints(r.stake)}` : '친선 0P';
        const statusBadge = isPlaying
          ? `<span class="pr-st is-live">진행 중</span>`
          : isEnded
            ? `<span class="pr-st is-full">판 종료</span>`
            : (isFull ? `<span class="pr-st is-full">만원</span>` : `<span class="pr-st is-open">대기 중</span>`);
        const actionBtn = isMine
          ? `<button type="button" class="btn btn-ghost btn-sm" data-pub-resume="${esc(r.code)}">복귀</button>`
          : isEnded
            ? ''
            : canJoin
              ? `<button type="button" class="btn btn-gold btn-sm" data-pub-join="${esc(r.code)}">입장</button>`
              : `<button type="button" class="btn btn-sm pr-spec-btn" data-pub-spec="${esc(r.code)}">👁 관전</button>`;
        return `<div class="pub-room-row" data-pub-code="${esc(r.code)}">
          ${renderAvatarSVG(normalizeAvatar(r.hostAvatar), { size: 34, cls: 'pr-av' })}
          <div class="pr-info">
            <div class="pr-top">
              <b>${esc(gameName(r.gameId || 'blackwhite'))}</b>
              ${statusBadge}
            </div>
            <div class="pr-sub">
              <span>${esc(r.hostName || '호스트')}</span>
              <span>·</span>
              <span>${r.onlineCount || 1}/${r.maxSeats || 2}명</span>
              <span>·</span>
              <span class="pr-stake">${esc(stakeTxt)}</span>
            </div>
          </div>
          ${actionBtn}
        </div>`;
      }).join('')}
    </div>`;
  }

  async function doCreate() {
    const nm = readName();
    if (!nm) { toast('닉네임을 입력해 주세요'); nickEl.focus(); return; }
    sfx.tap();
    try {
      toast('방을 만드는 중…', 1200);
      const s = await createRoom({ seat: 'A', gameId: preGame || '', isPublic: isPublicRoom });
      ctx.go(`#/room/${s.code}`);
    } catch (e) {
      console.warn(e);
      toast('방을 만들지 못했습니다. 연결을 확인해 주세요', 2600);
    }
  }

  async function doSpectate(targetCode) {
    readName();
    const code = normalizeCode(targetCode);
    if (code.length !== 6) return;
    sfx.tap();
    try {
      const r = await joinAsSpectator(code);
      if (!r.ok) {
        toast(r.reason === 'closed' ? '종료된 방입니다' : '방을 찾을 수 없습니다', 2400);
        return;
      }
      if (r.meta && r.meta.status === 'playing' && r.meta.gameId) {
        ctx.go(`#/game/${r.meta.gameId}?mode=online&room=${code}`);
      } else {
        ctx.go(`#/room/${code}`);
      }
    } catch (e) {
      console.warn(e);
      toast('관전 입장하지 못했습니다', 2400);
    }
  }

  async function doJoin(targetCode) {
    const nm = readName();
    const code = normalizeCode(targetCode || codeEl.value);
    if (code.length !== 6) { toast('방 코드 6자리를 입력해 주세요'); codeEl.focus(); return; }
    if (!nm) { toast('닉네임을 입력해 주세요'); nickEl.focus(); return; }
    sfx.tap();
    try {
      const r = await joinRoom(code);
      if (!r.ok) {
        if (r.canSpectate) {
          const reasonTxt = r.reason === 'playing' ? '이미 게임이 진행 중인 방입니다.' : '방 정원이 가득 찼습니다.';
          const api = openModal({
            kicker: 'SPECTATE',
            title: '관전 모드로 입장할까요?',
            body: `<p style="margin:0;color:var(--ink-dim);font-size:14px;line-height:1.6">${reasonTxt}<br><b>관전 모드</b>로 입장하면 실시간 화면을 지켜보고 채팅·이모티콘으로 응원할 수 있습니다.</p>`,
            foot: `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
                   <button class="btn btn-gold" data-act="spec" type="button">👁 관전 입장</button>`,
          });
          api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
          api.foot.querySelector('[data-act="spec"]').addEventListener('click', () => {
            api.close();
            doSpectate(code);
          });
          return;
        }
        const msg = r.reason === 'not_found' ? '그 코드의 방이 없습니다'
          : r.reason === 'closed' ? '종료된 방입니다'
            : r.reason === 'ended' ? '이미 끝난 대전입니다. 새 방을 만들거나 다른 방에 입장해 주세요'
            : r.reason === 'same_browser' ? '같은 브라우저에서는 게스트로 입장할 수 없습니다. 시크릿 창이나 다른 기기를 써 주세요'
              : '입장하지 못했습니다';
        toast(msg, 2800);
        return;
      }
      ctx.go(`#/room/${code}`);
    } catch (e) {
      console.warn(e);
      toast('입장하지 못했습니다. 연결을 확인해 주세요', 2600);
    }
  }

  function onClick(e) {
    const pubOpt = e.target.closest('[data-pubopt]');
    if (pubOpt) {
      sfx.tap();
      isPublicRoom = pubOpt.dataset.pubopt === '1';
      root.querySelectorAll('[data-pubopt]').forEach((b) => {
        const on = (b.dataset.pubopt === '1') === isPublicRoom;
        b.classList.toggle('is-active', on);
        b.classList.toggle('gold', on);
      });
      return;
    }
    const pubResume = e.target.closest('[data-pub-resume]');
    if (pubResume) {
      sfx.tap();
      ctx.go(`#/room/${normalizeCode(pubResume.dataset.pubResume)}`);
      return;
    }
    const pubJoin = e.target.closest('[data-pub-join]');
    if (pubJoin) {
      doJoin(pubJoin.dataset.pubJoin);
      return;
    }
    const pubSpec = e.target.closest('[data-pub-spec]');
    if (pubSpec) {
      doSpectate(pubSpec.dataset.pubSpec);
      return;
    }
    const rmBtn = e.target.closest('[data-rmode]');
    if (rmBtn) {
      sfx.tap();
      rankMode = rmBtn.dataset.rmode === 'all' ? 'all' : 'season';
      paintRank();
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'create') doCreate();
    if (btn.dataset.act === 'join') doJoin();
    if (btn.dataset.act === 'refill') doRefill();
    if (btn.dataset.act === 'refresh-pub') { sfx.tap(); paintPublicRooms(); }
    if (btn.dataset.act === 'share-card') { sfx.tap(); openShareCardModal(); }
  }
  function onCodeInput() {
    codeEl.value = normalizeCode(codeEl.value);
  }
  root.addEventListener('click', onClick);
  codeEl.addEventListener('input', onCodeInput);

  paintPublicRooms();
  paintRank();

  /* 열린 공개 방 목록을 주기적으로 새로 받아온다(다른 사람의 방 개설·종료가 바로 보이도록) */
  const pubTimer = window.setInterval(() => {
    if (destroyed || document.hidden) return;
    paintPublicRooms();
  }, 12000);
  const onVis = () => { if (!document.hidden && !destroyed) paintPublicRooms(); };
  document.addEventListener('visibilitychange', onVis);

  return {
    destroy() {
      destroyed = true;
      window.clearInterval(pubTimer);
      document.removeEventListener('visibilitychange', onVis);
      root.removeEventListener('click', onClick);
      codeEl.removeEventListener('input', onCodeInput);
    },
  };
}

/* ======================================================================
   온라인 랭킹 목록 (허브 · 전적 탭 공용 — 시즌 / 전체 포인트)
   ====================================================================== */
export async function renderRankList(host, limit = 20, mode = 'season', seasonId = null) {
  if (!host) return;
  try {
    const fetchCap = Math.max(limit, 200);
    const allRows = mode === 'season'
      ? await fetchSeasonLeaderboard(seasonId, fetchCap)
      : await fetchLeaderboard(fetchCap);
    if (!allRows.length) {
      host.innerHTML = `<div class="rank-empty">${mode === 'season'
        ? '아직 이번 시즌 대전 기록이 없습니다.<br>첫 승자가 시즌 1위가 됩니다.'
        : '아직 온라인 대전 기록이 없습니다.<br>첫 대전의 승자가 1위가 됩니다.'}</div>`;
      return;
    }
    const me = playerId();
    const myIdx = allRows.findIndex((r) => r.pid === me);
    const myRow = myIdx >= 0 ? allRows[myIdx] : null;
    const rows = allRows.slice(0, limit);

    const fmtRec = (r) => {
      if (!r || !r.games) return '—';
      const wr = Math.round(((r.wins || 0) / r.games) * 100);
      return `${r.wins || 0}승 ${r.losses || 0}패 · ${wr}%`;
    };

    const myPinHtml = (() => {
      const myName = (myRow && myRow.name) || nickname() || loadState().players.me || '나';
      if (myRow) {
        const pts = myRow.points != null ? myRow.points : (mode === 'season' ? 0 : START_POINTS);
        const tierIco = mode === 'season' ? `${tierOf(myRow.peak || pts).ico} ` : '';
        return `<div class="rank-my-pin" aria-label="내 순위">
          <span class="rk-pin-lbl">내 순위</span>
          <span class="rk-n">${myIdx + 1}위</span>
          <span class="rk-name">${tierIco}${esc(myName)}<i class="rk-me">나</i></span>
          <span class="rk-pts">${formatPoints(pts)}</span>
          <span class="rk-rec">${fmtRec(myRow)}</span>
        </div>`;
      }
      return `<div class="rank-my-pin is-empty" aria-label="내 순위">
        <span class="rk-pin-lbl">내 순위</span>
        <span class="rk-n">—</span>
        <span class="rk-name">${esc(myName)}<i class="rk-me">나</i></span>
        <span class="rk-pts">—</span>
        <span class="rk-rec">기록 없음</span>
      </div>`;
    })();

    host.innerHTML = `${myPinHtml}<div class="rank-list">
      ${rows.map((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
        const topCls = i === 0 ? 'is-top1' : i === 1 ? 'is-top2' : i === 2 ? 'is-top3' : '';
        const pts = r.points != null ? r.points : (mode === 'season' ? 0 : START_POINTS);
        const tierIco = mode === 'season' ? `${tierOf(r.peak || pts).ico} ` : '';
        return `<div class="rank-row ${topCls} ${r.pid === me ? 'is-me' : ''}">
          <span class="rk-n">${medal}</span>
          <span class="rk-name">${tierIco}${esc(r.name || '플레이어')}${r.pid === me ? '<i class="rk-me">나</i>' : ''}</span>
          <span class="rk-pts">${formatPoints(pts)}</span>
          <span class="rk-rec">${fmtRec(r)}</span>
          <span class="rk-streak">${r.streak ? `🔥${r.streak}` : ''}</span>
        </div>`;
      }).join('')}
    </div>`;
  } catch (e) {
    console.warn('[online] ranking', e);
    host.innerHTML = `<div class="rank-empty">랭킹을 불러오지 못했습니다.<br>연결을 확인한 뒤 다시 열어 주세요.</div>`;
  }
}

/* ======================================================================
   #/room/:code — 대기실
   ====================================================================== */
export function renderRoom(root, params, ctx) {
  const segs = (location.hash || '').replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  const code = normalizeCode(segs[1] || params.get('code') || '');

  let session = currentSession();
  let destroyed = false;
  let navigating = false;
  let pickedGame = '';
  let settings = {};
  let stake = 0;
  const seatBals = { A: null, B: null, C: null, D: null, E: null, F: null, G: null, H: null };
  let copied = false;
  let ready = false;
  const cleanups = [];

  root.innerHTML = `<div class="online-hero"><span class="eyebrow">ONLINE</span><h1 class="oh-title">방 연결 중…</h1>
    <p class="oh-sub">잠시만 기다려 주세요.</p></div>`;

  (async () => {
    if (!session || session.code !== code) {
      const res = await resumeRoomDetailed(code);
      if (res && res.ok && res.session) {
        session = res.session;
      } else {
        if (res && (res.reason === 'ended' || res.reason === 'closed' || res.reason === 'not_found')) {
          clearSavedRoomSession();
          toast('방이 끝났습니다', 2200);
          ctx.go('#/lobby');
          return;
        }
        const meta = await roomExists(code).catch(() => null);
        toast(meta ? '이 방에 참여할 수 없습니다' : '방이 끝났습니다', 2400);
        ctx.go(meta ? '#/online' : '#/lobby');
        return;
      }
    }
    if (destroyed) return;
    mountRoom();
  })().catch((e) => {
    console.warn('[room]', e);
    toast('방에 연결하지 못했습니다', 2400);
    ctx.go('#/online');
  });

  function mountRoom() {
    const isHost = session.seat === 'A';
    const isSpec = !!session.isSpectator;
    const meta0 = session.meta || {};
    if (meta0.status === 'playing' && meta0.gameId) {
      navigating = true;
      ctx.go(`#/game/${meta0.gameId}?mode=online&room=${code}`);
      return;
    }
    pickedGame = meta0.gameId || pickedGame || 'blackwhite';
    settings = meta0.settings ? mergeSettings(pickedGame, settingsOf(meta0)) : storedSettings(pickedGame);
    stake = Number.isFinite(Number(meta0.stake)) ? Number(meta0.stake) : 0;

    function isMultiGameId(id) {
      const g = getGame(id);
      if (g && Number(g.players) > 2) return true;
      const schema = SETTING_SCHEMA[id] || [];
      return schema.some((x) => x.k === 'seats');
    }

    function maxSeatsOf() {
      const schema = SETTING_SCHEMA[pickedGame] || [];
      const seatField = schema.find((x) => x.k === 'seats');
      if (seatField && Array.isArray(seatField.opts) && seatField.opts.length) {
        const nums = seatField.opts.map((o) => Number(o[0])).filter((n) => Number.isFinite(n));
        const minS = Math.min(...nums);
        const maxS = Math.max(...nums);
        const defS = Number((MATCH_DEFAULTS[pickedGame] && MATCH_DEFAULTS[pickedGame].seats) || maxS);
        const wanted = Number(settings.seats) || Number((session.meta || {}).maxSeats) || defS;
        return Math.max(minS, Math.min(maxS, wanted));
      }
      const g = getGame(pickedGame);
      if (g && Number(g.players) > 2) {
        return Math.max(2, Math.min(8, Number((session.meta || {}).maxSeats) || Number(g.players)));
      }
      return 2;
    }

    function seatInfo(st) {
      const m = session.meta || {};
      const fromMap = m.seats && m.seats[st];
      if (fromMap && fromMap.pid) return fromMap;
      if (st === 'A' && m.hostPid) return { pid: m.hostPid, name: m.hostName || '호스트', ready: true };
      if (st === 'B' && m.guestPid) return { pid: m.guestPid, name: m.guestName || '게스트', ready: !!m.guestReady };
      return null;
    }

    function seatOnline(st) {
      return st === session.seat || !!(session.peers && session.peers[st] && session.peers[st].online);
    }

    function myReadyFromMeta() {
      if (isHost) return true;
      const info = seatInfo(session.seat);
      if (info && info.ready != null) return !!info.ready;
      return session.seat === 'B' ? !!((session.meta || {}).guestReady) : false;
    }

    ready = myReadyFromMeta();

    if (isHost && meta0.code && (!meta0.gameId || !meta0.settings)) {
      patchMeta({
        gameId: pickedGame,
        settings: JSON.stringify(settings),
        stake,
        maxSeats: maxSeatsOf(),
      }).catch(() => {});
    }

    let lastBalKey = '';
    let roomGameQuery = '';
    let roomGameBucket = 'all'; // 'all' | '2' | '3-4' | '5+' | 'fav'
    function parseSeries(metaObj) {
      if (!metaObj || !metaObj.series) return null;
      try {
        const s = typeof metaObj.series === 'string' ? JSON.parse(metaObj.series) : metaObj.series;
        return s && s.active && Array.isArray(s.games) && s.games.length ? s : null;
      } catch { return null; }
    }
    function pickRandomSeriesGames(count, humanCount) {
      const wantMulti = humanCount >= 3;
      const eligible = PLAYABLE_ONLINE.filter((id) => {
        const gm = getGame(id);
        if (!gm) return false;
        return wantMulti ? gm.players >= humanCount : true;
      });
      const pool = (eligible.length >= count ? eligible : PLAYABLE_ONLINE).slice();
      for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      return pool.slice(0, count);
    }
    function quickNextPicks() {
      const pool = PLAYABLE_ONLINE.filter((id) => id !== pickedGame);
      const out = [];
      const seed = (code || 'ABC').split('').reduce((a, c) => a + c.charCodeAt(0), pickedGame.length * 7);
      for (let i = 0; i < 3 && pool.length; i += 1) {
        const idx = (seed + i * 17) % pool.length;
        out.push(pool.splice(idx, 1)[0]);
      }
      return out;
    }
    function filteredRoomGames() {
      const favSet = new Set(favoriteIds());
      const q = roomGameQuery.trim().toLowerCase();
      return PLAYABLE_ONLINE.filter((id) => {
        const gm = getGame(id);
        if (!gm) return false;
        if (roomGameBucket === 'fav' && !favSet.has(id)) return false;
        if (roomGameBucket !== 'all' && roomGameBucket !== 'fav' && playerBucket(gm) !== roomGameBucket) return false;
        if (q) {
          const hay = `${gm.name} ${gm.sub || ''} ${(gm.genres || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }
    function buildInviteText(link) {
      const gm = getGame(pickedGame);
      const maxS = maxSeatsOf();
      const stakeLabel = stake > 0 ? `${formatPoints(stake)} 대전` : '친선전';
      return `🎮 [MIND ARENA] ${gm ? gm.name : pickedGame} 한 판 해요!\n👥 ${maxS}인 · ${stakeLabel}\n🔑 방 코드: ${code}\n👉 ${link}`;
    }
    function refreshWallets(force = false) {
      if (force) lastBalKey = '';
      const activeSeats = SEAT_ORDER.slice(0, maxSeatsOf());
      const entries = activeSeats.map((st) => [st, seatInfo(st)]);
      const key = entries.map(([st, info]) => `${st}:${(info && info.pid) || ''}`).join('|');
      const allLoaded = entries.every(([st, info]) => !info || !info.pid || seatBals[st] != null);
      if (key === lastBalKey && allLoaded) return;
      lastBalKey = key;
      entries.forEach(([st, info]) => {
        if (!info || !info.pid) { seatBals[st] = null; return; }
        loadWallet(info.pid, info.name).then((w) => {
          seatBals[st] = w.balance;
          if (!destroyed) paint();
        }).catch(() => {});
      });
    }
    refreshWallets();

    /* 정산 직후처럼 내 지갑이 바뀌면 대기실 잔액 표시만 갱신한다
       (지갑 로드 → 이벤트 → 재로드 루프를 만들지 않도록 값이 바뀐 경우에만 다시 그린다) */
    const onWalletChange = (e) => {
      if (destroyed || navigating) return;
      const w = (e && e.detail) || {};
      const mySeat = session.seat;
      if (!mySeat || w.balance == null) return;
      if (seatBals[mySeat] === w.balance) return;
      seatBals[mySeat] = w.balance;
      paint();
    };
    window.addEventListener('ma:wallet-change', onWalletChange);
    cleanups.push(() => window.removeEventListener('ma:wallet-change', onWalletChange));

    cleanups.push(session.onMetaChange(() => {
      if (destroyed || navigating) return;
      const m = session.meta || {};
      if (m.status === 'playing' && m.gameId) {
        navigating = true;
        ctx.go(`#/game/${m.gameId}?mode=online&room=${code}`);
        return;
      }
      if (m.status === 'closed') {
        toast('호스트가 방을 닫았습니다', 2400);
        navigating = true;
        closeSession({ silent: true }).finally(() => ctx.go('#/online'));
        return;
      }
      if (!isHost) {
        if (m.gameId) pickedGame = m.gameId;
        settings = mergeSettings(pickedGame, settingsOf(m));
        stake = Number.isFinite(Number(m.stake)) ? Number(m.stake) : 0;
        ready = myReadyFromMeta();
      }
      refreshWallets();
      paint();
    }));

    let lastPresence = null;
    cleanups.push(session.onPresence(() => {
      if (destroyed || navigating) return;
      const sig = SEAT_ORDER.map((st) => {
        const p = (session.peers && session.peers[st]) || {};
        return `${st}:${seatOnline(st)}:${p.left ? 1 : 0}:${p.name || ''}`;
      }).join('|');
      if (sig === lastPresence) return;
      lastPresence = sig;
      paint();
    }));

    cleanups.push(session.onSpectators(() => {
      if (!destroyed && !navigating) paint();
    }));

    /* 호스트가 대기실에서 사라지면 게스트가 무한 대기하지 않도록 정리한다 */
    let hostGoneTimer = 0;
    cleanups.push(session.onPresence((opp) => {
      if (destroyed || navigating || isHost) return;
      const hostOnline = !!(session.peers && session.peers.A && session.peers.A.online);
      if (hostOnline) {
        if (hostGoneTimer) { window.clearTimeout(hostGoneTimer); hostGoneTimer = 0; toast('호스트와 다시 연결되었습니다', 1600); }
        return;
      }
      if (hostGoneTimer) return;
      hostGoneTimer = window.setTimeout(() => {
        hostGoneTimer = 0;
        if (destroyed || navigating) return;
        const still = !!(session.peers && session.peers.A && session.peers.A.online);
        if (still) return;
        navigating = true;
        toast('호스트가 방을 떠났습니다. 온라인 허브로 돌아갑니다', 2600);
        closeSession({ silent: true }).finally(() => ctx.go('#/online'));
      }, 20000);
    }));
    cleanups.push(() => { if (hostGoneTimer) window.clearTimeout(hostGoneTimer); });

    cleanups.push(session.onClosed(() => {
      if (destroyed || navigating) return;
      navigating = true;
      toast('방이 종료되었습니다', 2200);
      ctx.go('#/online');
    }));

    const roomSocial = mountGameSocial({ mode: 'online', room: session });
    cleanups.push(() => roomSocial.destroy());

    function onlineHumans(maxSeats) {
      return SEAT_ORDER.slice(0, maxSeats)
        .map((st) => {
          const info = seatInfo(st);
          if (!info || !info.pid) return null;
          if (!seatOnline(st)) return null;
          return { seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, ready: st === 'A' ? true : !!(info.ready || (st === 'B' && (session.meta || {}).guestReady)) };
        })
        .filter(Boolean);
    }

    function paint() {
      if (destroyed) return;
      const m = session.meta || {};
      if (!isHost) {
        if (m.gameId) pickedGame = m.gameId;
        settings = mergeSettings(pickedGame, settingsOf(m));
        ready = myReadyFromMeta();
      }
      const schema = SETTING_SCHEMA[pickedGame] || [];
      const maxSeats = maxSeatsOf();
      const isMulti = isMultiGameId(pickedGame);
      const fillAi = isMulti && settings.fillAi !== false;
      const humans = onlineHumans(maxSeats);
      const onlineCount = humans.length;
      const oppHere = onlineCount >= 2;
      const willHaveBots = isMulti && fillAi && onlineCount < maxSeats;
      const allGuestsReady = humans.filter((h) => h.seat !== 'A').every((h) => h.ready);

      const stakeSub = willHaveBots
        ? 'AI 봇 포함 · 친선전 (0P · 랭킹 제외)'
        : stake > 0
          ? (maxSeats > 2
            ? `1위 승리 보상 100% · 패자 각 −${formatPoints(stake)}`
            : `승자 +${formatPoints(stake)} · 패자 −${formatPoints(stake)}`)
          : '친선전 (포인트 변동 없음)';

      let playersHtml = '';
      if (maxSeats > 2) {
        playersHtml = `<div class="room-players multi ${maxSeats >= 7 ? 'is-eight' : ''}">
          ${SEAT_ORDER.slice(0, maxSeats).map((st) => {
            const info = seatInfo(st);
            const here = !!(info && info.pid && seatOnline(st));
            const me = st === session.seat;
            const botSlot = !here && fillAi;
            const nm = here ? (info.name || `플레이어 ${st}`) : (botSlot ? BOT_LABEL[st] : `빈 좌석 ${st}`);
            const seatReady = st === 'A' ? true : !!((info && info.ready) || (st === 'B' && m.guestReady));
            const bal = here && seatBals[st] != null ? ` · <b>${formatPoints(seatBals[st])}</b>` : '';
            const tag = st === 'A'
              ? `호스트${bal}`
              : here
                ? `${seatReady ? '준비 완료' : '입장함'}${bal}`
                : botSlot
                  ? 'AI 봇 자동 참가'
                  : '입장 대기 중';
            const av = here
              ? (me ? myAvatar() : normalizeAvatar(info.avatar || (st === 'A' ? m.hostAvatar : (st === 'B' ? m.guestAvatar : null))))
              : avatarForBot(`bot${st}`);
            return `<div class="rp seat-${st.toLowerCase()} ${me ? 'is-me' : ''} ${here ? 'is-here' : (botSlot ? 'is-bot' : 'is-away')}">
              <span class="rp-dot"></span>
              <div class="rp-row">
                ${renderAvatarSVG(av, { size: 30, cls: 'rp-av' })}
                <div class="rp-info">
                  <span class="rp-name"><em class="rp-sym">${SEAT_SYM[st]}</em>${esc(nm)}${me ? '<i>나</i>' : ''}</span>
                  <span class="rp-tag">${tag}</span>
                </div>
              </div>
            </div>`;
          }).join('')}
        </div>`;
      } else {
        const leftName = m.hostName || '호스트';
        const bInfo = seatInfo('B');
        const rightHere = !!(bInfo && bInfo.pid && seatOnline('B'));
        const botSlot = !rightHere && fillAi;
        const rightName = rightHere ? (bInfo.name || '게스트') : (botSlot ? BOT_LABEL.B : (m.guestName || '게스트'));
        const guestReady = !!((bInfo && bInfo.ready) || m.guestReady);
        const hostAv = isHost ? myAvatar() : normalizeAvatar((seatInfo('A') && seatInfo('A').avatar) || m.hostAvatar);
        const guestAv = (!isHost && !isSpec) ? myAvatar() : (rightHere ? normalizeAvatar((bInfo && bInfo.avatar) || m.guestAvatar) : avatarForBot('botB'));
        playersHtml = `<div class="room-players">
          <div class="rp ${isHost ? 'is-me' : ''} ${isHost ? 'is-here' : (seatOnline('A') ? 'is-here' : 'is-away')}">
            <span class="rp-dot"></span>
            <div class="rp-row">
              ${renderAvatarSVG(hostAv, { height: 62, full: true, cls: 'rp-av' })}
              <div class="rp-info">
                <span class="rp-name">${esc(leftName)}${isHost ? '<i>나</i>' : ''}</span>
                <span class="rp-tag">호스트${seatBals.A != null ? ` · <b>${formatPoints(seatBals.A)}</b>` : ''}</span>
              </div>
            </div>
          </div>
          <div class="rp right ${!isHost && !isSpec ? 'is-me' : ''} ${!isHost && !isSpec ? 'is-here' : (rightHere ? 'is-here' : (botSlot ? 'is-bot' : 'is-away'))}">
            <span class="rp-dot"></span>
            <div class="rp-row" style="padding-left:0;padding-right:10px;flex-direction:row-reverse">
              ${renderAvatarSVG(guestAv, { height: 62, full: true, cls: 'rp-av' })}
              <div class="rp-info" style="align-items:flex-end">
                <span class="rp-name">${esc(rightName)}${!isHost && !isSpec ? '<i>나</i>' : ''}</span>
                <span class="rp-tag">${(isHost || isSpec) ? (rightHere ? (guestReady ? '준비 완료' : '입장함') : (botSlot ? 'AI 봇 자동 참가' : '기다리는 중')) : '게스트'}${rightHere && seatBals.B != null ? ` · <b>${formatPoints(seatBals.B)}</b>` : ''}</span>
              </div>
            </div>
          </div>
        </div>`;
      }

      const minHumans = pickedGame === 'minority' ? 3 : 2;
      const canHostStart = isMulti ? (fillAi || onlineCount >= minHumans) : oppHere;
      const startBtnLabel = canHostStart
        ? (willHaveBots ? `게임 시작 (사람 ${onlineCount} + AI ${maxSeats - onlineCount})` : '게임 시작')
        : '상대 입장을 기다리는 중';
      const startNote = willHaveBots
        ? `빈 좌석 ${maxSeats - onlineCount}곳에 AI 봇이 참가합니다. (AI 포함 경기는 0P 친선 처리)`
        : oppHere
          ? (allGuestsReady ? '모든 참가자가 준비되었습니다.' : '준비하지 않은 참가자가 있습니다.')
          : '초대 링크를 보내 상대를 기다리세요.';

      const isPub = m.isPublic !== false;
      const rivalHuman = humans.find((h) => h.seat !== session.seat);
      const h2h = rivalHuman ? headToHead(rivalHuman.name, pickedGame) : null;
      const h2hHtml = rivalHuman && h2h && h2h.total > 0
        ? `<div class="room-h2h">
            <span>⚔️ <b>${esc(rivalHuman.name)}</b>님과 상대 전적</span>
            <b>${h2h.wins}승 ${h2h.losses}패${h2h.draws ? ` ${h2h.draws}무` : ''} <em>(${h2h.winRate}%)</em></b>
            ${h2h.gameTotal > 0 ? `<small>· ${esc(gameName(pickedGame))} ${h2h.gameWins}승 ${h2h.gameLosses}패</small>` : ''}
          </div>`
        : '';
      const series = parseSeries(m);
      const seriesDone = !!(series && series.idx >= series.games.length);
      let seriesHtml = '';
      if (series) {
        const scoreRows = SEAT_ORDER.slice(0, maxSeats)
          .map((st) => {
            const info = seatInfo(st);
            if (!info || !info.pid) return null;
            return { seat: st, name: info.name || st, pts: Number((series.scores || {})[st]) || 0 };
          })
          .filter(Boolean)
          .sort((a, b) => b.pts - a.pts);
        const topPts = scoreRows.length ? scoreRows[0].pts : 0;
        const champs = scoreRows.filter((r) => r.pts === topPts && topPts > 0);
        seriesHtml = `<div class="series-card ${seriesDone ? 'is-done' : ''}">
          <div class="ser-head">
            <b>🏆 3게임 미니 토너먼트</b>
            <span>${seriesDone ? '최종 완료' : `${Math.min(series.idx + 1, series.games.length)} / ${series.games.length}경기`}</span>
          </div>
          <div class="ser-steps">
            ${series.games.map((gid, i) => {
              const done = i < series.idx;
              const cur = i === series.idx && !seriesDone;
              const lg = (series.log || [])[i];
              return `<div class="ser-step ${done ? 'is-done' : ''} ${cur ? 'is-cur' : ''}">
                <span>${i + 1}경기</span>
                <b>${esc(gameName(gid))}</b>
                ${done && lg ? `<small>${lg.winner === 'draw' ? '무승부' : `${esc(lg.winnerName)} 승`}</small>` : (cur ? '<small>다음 경기</small>' : '<small>대기</small>')}
              </div>`;
            }).join('')}
          </div>
          <div class="ser-scores">
            ${scoreRows.map((r) => `<span class="ser-sc ${seriesDone && r.pts === topPts && topPts > 0 ? 'is-champ' : ''}">${esc(r.name)} <b>${r.pts}승</b></span>`).join('')}
          </div>
          ${seriesDone ? `<p class="ser-win">${champs.length === 1 ? `🎉 ${esc(champs[0].name)} 최종 우승!` : (champs.length > 1 ? `🤝 ${champs.map((c) => esc(c.name)).join(' · ')} 공동 우승!` : '3경기 모두 종료되었습니다!')}</p>` : ''}
          ${isHost ? `<div class="ser-acts">
            <button type="button" class="btn btn-gold btn-sm" data-act="series-new">🔄 새 3게임 토너먼트</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="series-stop">일반 모드로</button>
          </div>` : ''}
        </div>`;
      } else if (isHost) {
        const quickIds = quickNextPicks();
        seriesHtml = `<div class="series-bar">
          <div class="ser-quick-row">
            <span class="ser-qlbl">⚡ 빠른 전환</span>
            ${quickIds.map((gid) => `<button type="button" class="rg-chip" data-game="${gid}">${esc(gameName(gid))}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-ghost btn-sm btn-block" data-act="series-new">🏆 랜덤 3게임 미니 토너먼트 시작</button>
        </div>`;
      }

      const visibleGames = filteredRoomGames();
      root.innerHTML = `
        <div class="room-head">
          <button class="ghead-back" data-act="leave" type="button" aria-label="나가기">${icons.back}</button>
          <div class="room-title">
            <span class="eyebrow">${isSpec ? 'SPECTATE ROOM' : 'ONLINE ROOM'}</span>
            <h1>${esc(gameName(pickedGame))} <small>${isSpec ? '관전 대기' : '대기실'}</small></h1>
          </div>
          <div class="room-head-badges">
            ${session.spectatorCount > 0 ? `<span class="badge badge-spec">👁 ${session.spectatorCount}</span>` : ''}
            <span class="badge ${isSpec ? 'badge-spec' : (onlineCount >= 2 ? 'badge-live' : 'badge-soon')}">${isSpec ? '👁 관전 중' : `${onlineCount}/${maxSeats} 접속`}</span>
          </div>
        </div>

        <div class="room-code-card sys">
          <div class="rc-top">
            <span class="sys-tag">SYSTEM</span>
            <span class="rc-k">방 코드</span>
            <b class="rc-code" data-code>${esc(code)}</b>
            ${isHost
              ? `<button class="rc-pub-toggle ${isPub ? 'is-pub' : ''}" data-act="toggle-public" type="button">${isPub ? '🌐 공개 방' : '🔒 비공개'}</button>`
              : `<span class="rc-pub-badge">${isPub ? '🌐 공개 방' : '🔒 비공개'}</span>`}
          </div>
          <div class="sys-subline">${isSpec ? 'SPECTATE' : 'ROOM LIVE'} · ${onlineCount}/${maxSeats} SEATS · ${isPub ? 'PUBLIC' : 'PRIVATE'} · HB 5s<i class="caret"></i></div>
          <div class="rc-actions">
            <button class="btn btn-gold btn-sm" data-act="share" type="button">📤 카톡·앱 공유</button>
            <button class="btn btn-ghost btn-sm" data-act="copy" type="button">${copied ? '복사됨 ✓' : '링크 복사'}</button>
            <button class="btn btn-ghost btn-sm" data-act="copy-msg" type="button">초대 문구</button>
          </div>
          <p class="rc-note">6자리 코드를 알려주거나 초대 링크를 보내세요.${isPub ? ' 공개 방으로 설정되어 온라인 허브 목록에 표시됩니다.' : ''}${maxSeats > 2 ? ` 최대 ${maxSeats}명까지 함께 입장할 수 있습니다.` : ''}</p>
        </div>

        ${playersHtml}
        ${h2hHtml}
        ${seriesHtml}

        <div class="section-head"><h2>참가 포인트 선택</h2><span class="sub">${stakeSub}</span></div>
        <div class="room-settings" style="margin-bottom:4px">
          <div class="rs-block">
            <div class="seg seg-3">
              ${STAKES.map((st) => `
                <button type="button" data-stake="${st.val}"
                  class="${stake === st.val ? 'is-active gold' : ''}"
                  ${isHost ? '' : 'disabled'}>${esc(st.label)}</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="section-head">
          <h2>게임 선택 <small style="font-size:12px;color:var(--ink-mute);font-weight:600">(${visibleGames.length}/${PLAYABLE_ONLINE.length})</small></h2>
          ${isHost
            ? `<button class="btn btn-ghost btn-sm" data-act="random-game" type="button">🎲 랜덤</button>`
            : `<span class="sub">호스트가 고르는 중</span>`}
        </div>
        ${isHost ? `<div class="rg-tools">
          <input class="input rg-search" id="rg-search" type="search" value="${esc(roomGameQuery)}" placeholder="${PLAYABLE_ONLINE.length}종 게임 검색 (예: 흑과 백, 장기, 포커…)" autocomplete="off">
          <div class="rg-chips">
            ${[['all', '전체'], ['2', '1:1'], ['3-4', '3~4인'], ['5+', '5인+'], ['fav', '★ 즐겨찾기']].map(([k, lbl]) => `
              <button type="button" class="rg-chip ${roomGameBucket === k ? 'is-active' : ''}" data-rgb="${k}">${lbl}</button>
            `).join('')}
          </div>
        </div>` : ''}
        <div class="room-games">
          ${visibleGames.length ? visibleGames.map((id) => {
            const gm = getGame(id);
            if (!gm) return '';
            return `<button class="room-game ${id === pickedGame ? 'is-active' : ''}" data-game="${id}" type="button" ${isHost ? '' : 'disabled'}>
              <span class="rg-name">${esc(gameTitle(gm))}</span>
              <span class="rg-sub">${esc(gm.playersLabel || '')} · ${esc(gm.sub || '')}</span>
            </button>`;
          }).join('') : `<p class="dim" style="grid-column:1/-1;text-align:center;padding:12px 0">조건에 맞는 게임이 없습니다.</p>`}
        </div>

        <div class="section-head"><h2>경기 설정</h2><span class="sub">${isHost ? '변경하면 바로 반영됩니다' : '호스트 설정'}</span></div>
        <div class="room-settings">
          ${schema.map((row) => `
            <div class="rs-block">
              <div class="rs-label">${esc(row.label)}</div>
              <div class="seg">
                ${row.opts.map(([v, label]) => `
                  <button type="button" data-set="${row.k}" data-val="${String(v)}"
                    class="${String(settings[row.k]) === String(v) ? 'is-active gold' : ''}"
                    ${isHost ? '' : 'disabled'}>${esc(label)}</button>`).join('')}
              </div>
            </div>`).join('') || '<p class="dim">이 게임은 추가 설정이 없습니다.</p>'}
        </div>

        ${isHost
          ? `<div class="room-foot">
              <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">
                ${startBtnLabel}
              </button>
              <p class="rc-note">${startNote}</p>
            </div>`
          : isSpec
            ? `<div class="room-foot">
                <div class="spec-wait-note">👁 관전 모드로 대기 중입니다.<br>호스트가 게임을 시작하면 실시간 중계 화면으로 자동 이동합니다.</div>
              </div>`
            : `<div class="room-foot">
                <button class="btn ${ready ? 'btn-ghost' : 'btn-gold'} btn-block btn-lg" data-act="ready" type="button">
                  ${ready ? '준비 취소' : '준비 완료'}
                </button>
                <p class="rc-note">호스트가 게임을 시작하면 자동으로 넘어갑니다.</p>
              </div>`}

        <div class="rs-actions" style="margin-top:6px">
          <button class="btn btn-ghost btn-sm" data-act="leave" type="button">${isSpec ? '관전 나가기' : '방 나가기'}</button>
        </div>
      `;
    }

    async function onRoomClick(e) {
      const stakeBtn = e.target.closest('[data-stake]');
      if (stakeBtn) {
        if (!isHost) return;
        const nextStake = Math.max(0, Number(stakeBtn.dataset.stake) || 0);
        if (nextStake === stake) return;
        stake = nextStake;
        sfx.tap();
        patchMeta({ stake }).catch(() => {});
        paint();
        return;
      }

      const setBtn = e.target.closest('[data-set]');
      if (setBtn) {
        if (!isHost) return;
        const k = setBtn.dataset.set;
        const raw = setBtn.dataset.val;
        let v = raw;
        if (raw === 'true') v = true;
        else if (raw === 'false') v = false;
        else if (raw !== '' && !Number.isNaN(Number(raw))) v = Number(raw);
        settings = { ...settings, [k]: v };
        sfx.tap();
        const patch = { settings: JSON.stringify(settings) };
        if (isMultiGameId(pickedGame) && k === 'seats') patch.maxSeats = maxSeatsOf();
        patchMeta(patch).catch(() => {});
        paint();
        return;
      }

      const rgbBtn = e.target.closest('[data-rgb]');
      if (rgbBtn) {
        if (!isHost) return;
        sfx.tap();
        roomGameBucket = rgbBtn.dataset.rgb || 'all';
        paint();
        return;
      }

      const btn = e.target.closest('[data-act], [data-game]');
      if (!btn) return;

      if (btn.dataset.game) {
        if (session.seat !== 'A') return;
        const id = btn.dataset.game;
        if (id === pickedGame) return;
        sfx.tap();
        pickedGame = id;
        settings = storedSettings(id);
        await patchMeta({
          gameId: id,
          settings: JSON.stringify(settings),
          maxSeats: maxSeatsOf(),
        }).catch(() => {});
        paint();
        return;
      }

      const act = btn.dataset.act;
      if (act === 'series-new') {
        if (!isHost) return;
        const humans = onlineHumans(maxSeatsOf());
        const picks = pickRandomSeriesGames(3, humans.length);
        const ser = { active: true, games: picks, idx: 0, scores: {}, log: [] };
        sfx.flip();
        pickedGame = picks[0];
        settings = storedSettings(pickedGame);
        await patchMeta({
          gameId: pickedGame,
          settings: JSON.stringify(settings),
          maxSeats: maxSeatsOf(),
          series: JSON.stringify(ser),
        }).catch(() => {});
        toast(`🏆 3게임 토너먼트 생성: ${picks.map(gameName).join(' → ')}`, 2400);
        paint();
        return;
      }
      if (act === 'series-stop') {
        if (!isHost) return;
        sfx.tap();
        await patchMeta({ series: '' }).catch(() => {});
        toast('일반 자유 선택 모드로 전환했습니다', 1600);
        paint();
        return;
      }
      if (act === 'random-game') {
        if (!isHost) return;
        const pool = filteredRoomGames().filter((id) => id !== pickedGame);
        const list = pool.length ? pool : PLAYABLE_ONLINE.filter((id) => id !== pickedGame);
        if (!list.length) return;
        const pick = list[Math.floor(Math.random() * list.length)];
        sfx.flip();
        pickedGame = pick;
        settings = storedSettings(pick);
        await patchMeta({
          gameId: pick,
          settings: JSON.stringify(settings),
          maxSeats: maxSeatsOf(),
        }).catch(() => {});
        toast(`🎲 랜덤 선택: ${gameName(pick)}`, 1800);
        paint();
        return;
      }
      if (act === 'copy-msg') {
        sfx.tap();
        const txt = buildInviteText(inviteLink(code));
        try {
          await navigator.clipboard.writeText(txt);
          toast('카톡·메신저용 초대 문구를 복사했습니다', 1800);
        } catch {
          window.prompt('초대 문구를 복사하세요', txt);
        }
        return;
      }
      if (act === 'toggle-public') {
        if (!isHost) return;
        sfx.tap();
        const curPub = (session.meta || {}).isPublic !== false;
        const nextPub = !curPub;
        await patchMeta({ isPublic: nextPub }).catch(() => {});
        toast(nextPub ? '공개 방으로 전환했습니다 (목록에 노출)' : '비공개 코드방으로 전환했습니다', 1800);
        paint();
        return;
      }
      if (act === 'copy') {
        sfx.tap();
        const link = inviteLink(code);
        try {
          await navigator.clipboard.writeText(link);
          copied = true;
          toast('초대 링크를 복사했습니다', 1600);
        } catch {
          window.prompt('초대 링크를 복사하세요', link);
        }
        paint();
        return;
      }
      if (act === 'share') {
        sfx.tap();
        const link = inviteLink(code);
        const text = buildInviteText(link);
        if (navigator.share) {
          try { await navigator.share({ title: `MIND ARENA · ${gameName(pickedGame)}`, text, url: link }); } catch { /* noop */ }
        } else {
          try {
            await navigator.clipboard.writeText(text);
            toast('초대 문구와 링크를 복사했습니다', 1800);
          } catch {
            window.prompt('초대 링크를 복사하세요', link);
          }
        }
        return;
      }
      if (act === 'start') {
        if (session.seat !== 'A' || navigating) return;
        const maxSeats = maxSeatsOf();
        const isMulti = isMultiGameId(pickedGame);
        const fillAi = isMulti && settings.fillAi !== false;
        const humans = onlineHumans(maxSeats);
        const willHaveBots = isMulti && fillAi && humans.length < maxSeats;
        const minHumans = pickedGame === 'minority' ? 3 : 2;

        if (isMulti) {
          if (!fillAi && humans.length < minHumans) {
            toast(`최소 ${minHumans}명 이상 입장해야 시작할 수 있습니다`, 2000);
            return;
          }
        } else if (!session.opponent.online) {
          toast('상대가 입장하기를 기다리는 중입니다', 2000);
          return;
        }

        sfx.tap();
        const effectiveStake = willHaveBots ? 0 : stake;
        if (effectiveStake > 0) {
          if (isMulti && humans.length > 2) {
            const chk = await verifyMultiStakeBalances({ participants: humans, stake: effectiveStake });
            Object.entries(chk.balances || {}).forEach(([st, bal]) => { seatBals[st] = bal; });
            if (!chk.ok) {
              paint();
              const lowP = humans.find((h) => h.seat === chk.lowSeat);
              toast(`${(lowP && lowP.name) || '참가자'}님의 포인트가 부족합니다 (필요 ${formatPoints(effectiveStake)})`, 2600);
              return;
            }
          } else {
            const m = session.meta || {};
            const chk = await verifyStakeBalances({ hostPid: m.hostPid, guestPid: m.guestPid, stake: effectiveStake });
            if (chk.hostBal != null) seatBals.A = chk.hostBal;
            if (chk.guestBal != null) seatBals.B = chk.guestBal;
            if (!chk.ok) {
              paint();
              const who = chk.reason === 'host_low' ? (m.hostName || '호스트') : (m.guestName || '게스트');
              toast(`${who}님의 포인트가 부족합니다 (필요 ${formatPoints(effectiveStake)})`, 2600);
              return;
            }
          }
        }

        navigating = true;
        try {
          await startGame({ gameId: pickedGame, settings, stake: effectiveStake, maxSeats });
          ctx.go(`#/game/${pickedGame}?mode=online&room=${code}`);
        } catch {
          navigating = false;
        }
        return;
      }
      if (act === 'ready') {
        sfx.tap();
        ready = !ready;
        const patch = { [`seats/${session.seat}/ready`]: ready };
        if (session.seat === 'B') patch.guestReady = ready;
        await patchMeta(patch).catch(() => {});
        paint();
        return;
      }
      if (act === 'leave') {
        sfx.tap();
        await leaveRoom(ctx);
      }
    }

    const onRoomInput = (e) => {
      if (e.target && e.target.id === 'rg-search') {
        const pos = e.target.selectionStart;
        roomGameQuery = e.target.value || '';
        paint();
        const nextInp = root.querySelector('#rg-search');
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(pos, pos); } catch { /* noop */ }
        }
      }
    };
    root.addEventListener('click', onRoomClick);
    root.addEventListener('input', onRoomInput);
    cleanups.push(() => root.removeEventListener('click', onRoomClick));
    cleanups.push(() => root.removeEventListener('input', onRoomInput));

    paint();
  }

  async function leaveRoom(context) {
    if (navigating) return;
    navigating = true;
    try {
      if (session && session.isHost) await closeRoom();
      else await closeSession();
    } catch { /* noop */ }
    context.go('#/online');
  }

  return {
    destroy() {
      destroyed = true;
      cleanups.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}

/* 게임 화면에서 방으로 돌아올 때 쓰는 공용 헬퍼 */
export function leaveOnline(ctx, { message = '' } = {}) {
  const s = currentSession();
  const code = s ? s.code : '';
  (async () => {
    try {
      if (s && s.isHost) await closeRoom();
      else await closeSession();
    } catch { /* noop */ }
  })().finally(() => {
    if (message) toast(message, 2000);
    ctx.go(code ? '#/online' : '#/lobby');
  });
}
