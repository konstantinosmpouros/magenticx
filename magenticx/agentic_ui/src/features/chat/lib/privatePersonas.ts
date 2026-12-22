/**
 * The private-mode personas' data: each one's entrance glances, arrival
 * lines, quotes and idle acts (the shapes: shared/lib/types/privatePersona.ts; the
 * art: features/chat/components/private_pet_parts/). An act's id is also the
 * variant its disguise's parts animate to, so the art and this list agree on
 * the names. Every line is original and short, and says the same thing in
 * the persona's voice: this chat stays between us.
 */
import type { PersonaAct, PrivatePersona, PrivatePersonaId } from "@/shared/lib/types";

import type chatCatalogue from "@/features/chat/locales/en.json";

/**
 * A persona line is stored as its "chat" catalogue key (`personaLines.…`) and
 * worded at render (PersonaWhisper), so it follows the interface language.
 */
export type PersonaLineKey = `personaLines.${keyof (typeof chatCatalogue)["personaLines"]}`;

/** The ease of every two-way act (out and back). */
const IN_OUT = [0.45, 0, 0.55, 1] as const;

/** The quick look left, right and back that most personas do. */
const SHIFTY: PersonaAct = { id: "shifty", ms: 1300, glance: [["l", 0], ["r", 420], [null, 900]] };

export const PRIVATE_PERSONAS: Record<PrivatePersonaId, PrivatePersona> = {
  club: {
    id: "club",
    name: "The Night Club Owner",
    face: "lidded",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["r", 300], [null, 900]] },
    arrivals: ["personaLines.welcomeToTheBackRoom", "personaLines.rightThisWay", "personaLines.lookWhoMadeItIn"],
    quotes: [
      "personaLines.onTheHouse",
      "personaLines.youreOnTheList",
      "personaLines.membersOnlyDarling",
      "personaLines.whatsSaidHereStaysHere",
      "personaLines.noCamerasPastThisDoor",
      "personaLines.theBackRoomsAlwaysOpen",
      "personaLines.yourUsualCorner",
      "personaLines.theBandNeverTalks",
      "personaLines.somethingQuietForYou",
      "personaLines.leaveYourNameAtTheDoor",
      "personaLines.theRopeKnowsYou",
      "personaLines.onlyTheBestSecrets",
    ],
    acts: [
      { id: "scarf", ms: 1000 },
      { id: "glint", ms: 750 },
      { id: "brush", ms: 1000 },
      {
        id: "nod",
        ms: 1100,
        say: "personaLines.youreOnTheList",
        face: [["wink", 250], [null, 650]],
        pet: { y: [0, 3.5, 0], transition: { duration: 0.8, ease: IN_OUT } },
      },
      { id: "rope", ms: 2300, say: "personaLines.membersOnlyDarling" },
    ],
  },
  phantom: {
    id: "phantom",
    name: "The Phantom Boss",
    face: "glow",
    land: false,
    entrance: { id: "enter", ms: 2600, glance: [["l", 500], [null, 1000]] },
    arrivals: ["personaLines.lightsDownWereAlone", "personaLines.youFoundTheQuietSide", "personaLines.leaveTheSwitchAlone"],
    quotes: [
      "personaLines.youNeverSawMe",
      "personaLines.noLogsNoTrace",
      "personaLines.iWasNeverHere",
      "personaLines.shadowsKeepSecrets",
      "personaLines.thisChatLeavesNoFootprints",
      "personaLines.evenTheWallsForget",
      "personaLines.whoSaidThat",
      "personaLines.blinkAndImGone",
      "personaLines.onlyTheDarkKnows",
      "personaLines.silenceWorksForMe",
      "personaLines.theNightSawNothing",
      "personaLines.stillHereMaybe",
    ],
    acts: [
      { id: "flicker", ms: 1150 },
      {
        id: "turn",
        ms: 2250,
        glance: [["l", 100], ["r", 1050], [null, 1950]],
        pet: {
          rotate: [0, -5, -5, 5, 5, 0],
          x: [0, -2, -2, 2, 2, 0],
          transition: { duration: 2.2, times: [0, 0.15, 0.42, 0.57, 0.85, 1], ease: IN_OUT },
        },
      },
      { id: "dark", ms: 1100, face: [["dark", 0], [null, 750]] },
      { id: "vanish", ms: 1800, say: "personaLines.nowYouDont", face: [["dark", 300], [null, 1250]] },
      {
        id: "loom",
        ms: 1500,
        say: "personaLines.illBeWatchingTheDoor",
        pet: { scale: [1, 1.08, 1.08, 1], transition: { duration: 1.4, times: [0, 0.28, 0.72, 1], ease: IN_OUT } },
      },
    ],
  },
  lookout: {
    id: "lookout",
    name: "The Lookout",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 250], ["r", 650], [null, 1050]] },
    arrivals: ["personaLines.coastIsClear", "personaLines.streetsEmptyComeIn", "personaLines.inPositionBoss"],
    quotes: [
      "personaLines.coastIsClear",
      "personaLines.nobodysPeekingPromise",
      "personaLines.justReadingHonest",
      "personaLines.illKeepWatch",
      "personaLines.nothingInThePapers",
      "personaLines.noOneFollowedYou",
      "personaLines.allQuietOutHere",
      "personaLines.justMeAndMyPaper",
      "personaLines.eyesOnTheCorner",
      "personaLines.whistleIfYouNeedMe",
      "personaLines.todaysHeadlineNotYou",
      "personaLines.onlyAPigeonRelax",
      "personaLines.stuckOnTheCrossword",
    ],
    acts: [
      { id: "lower", ms: 1950, say: "personaLines.coastIsClear", glance: [["l", 450], ["r", 900], [null, 1400]] },
      { id: "rustle", ms: 1000 },
      SHIFTY,
      { id: "pageturn", ms: 900, say: "personaLines.nothingInThePapers" },
      {
        id: "sidle",
        ms: 1600,
        say: "personaLines.justReadingHonest",
        glance: [["r", 300], [null, 1250]],
        pet: { x: [0, -7, -7, 0], transition: { duration: 1.5, times: [0, 0.25, 0.75, 1], ease: IN_OUT } },
      },
    ],
  },
  consigliere: {
    id: "consigliere",
    name: "The Consigliere",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 250], ["r", 650], [null, 1050]] },
    arrivals: ["personaLines.betweenUs", "personaLines.iWasExpectingYou", "personaLines.haveASeatLetsTalk"],
    quotes: [
      "personaLines.betweenUs",
      "personaLines.sayNoMore",
      "personaLines.aMatterOfDiscretion",
      "personaLines.considerItForgotten",
      "personaLines.offTheRecordOfCourse",
      "personaLines.myLipsAreSealed",
      "personaLines.aWordOfAdviceWhisper",
      "personaLines.iNeverWriteItDown",
      "personaLines.wiselyPut",
      "personaLines.officiallyIKnowNothing",
      "personaLines.leaveItWithMe",
      "personaLines.itStaysInThisRoom",
    ],
    acts: [
      { id: "brow", ms: 1100 },
      { id: "peek", ms: 1550, glance: [["up", 200], [null, 1250]] },
      { id: "glint", ms: 700 },
      {
        id: "nod",
        ms: 1300,
        say: "personaLines.sayNoMore",
        glance: [["down", 0], [null, 1000]],
        pet: { y: [0, 2.5, 0, 2.5, 0], transition: { duration: 1.2, ease: IN_OUT } },
      },
      { id: "tie", ms: 1100, say: "personaLines.aMatterOfDiscretion", glance: [["down", 0], [null, 900]] },
    ],
  },
  informant: {
    id: "informant",
    name: "The Informant",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 200], ["r", 500], ["l", 800], [null, 1150]] },
    arrivals: ["personaLines.psstOverHere", "personaLines.youCameAloneGood", "personaLines.actNaturalWalkWithMe"],
    quotes: [
      "personaLines.psstNobodysListening",
      "personaLines.iWasntHere",
      "personaLines.youDidntHearItFromMe",
      "personaLines.keepItOnTheDownLow",
      "personaLines.noNamesNoRecords",
      "personaLines.thisNeverHappened",
      "personaLines.iKnowAGuy",
      "personaLines.wordOnTheStreetNothing",
      "personaLines.readItThenForgetIt",
      "personaLines.notHereOkHere",
      "personaLines.theCollarStaysUp",
      "personaLines.weNeverMet",
    ],
    acts: [
      { id: "shifty", ms: 1300, glance: [["l", 0], ["r", 330], ["l", 660], [null, 1000]] },
      { id: "tug", ms: 950 },
      { id: "brim", ms: 1150, glance: [["down", 150], [null, 900]] },
      {
        id: "lean",
        ms: 1700,
        say: "personaLines.psstNobodysListening",
        glance: [["r", 150], [null, 1350]],
        pet: { rotate: [0, 7, 7, 0], x: [0, 3, 3, 0], transition: { duration: 1.6, times: [0, 0.22, 0.78, 1], ease: IN_OUT } },
      },
      {
        id: "duck",
        ms: 1400,
        say: "personaLines.iWasntHere",
        glance: [["l", 350], ["r", 700], [null, 1100]],
        pet: { y: [0, 4, 4, 0], transition: { duration: 1.3, times: [0, 0.25, 0.75, 1], ease: IN_OUT } },
      },
    ],
  },
  don: {
    id: "don",
    name: "The Don",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 250], ["r", 650], [null, 1050]] },
    arrivals: ["personaLines.comeInCloseTheDoor", "personaLines.youHonourThisRoom", "personaLines.makeYourselfAtHome"],
    quotes: [
      "personaLines.shh",
      "personaLines.respectAndSilence",
      "personaLines.youHaveMyWord",
      "personaLines.considerItHandled",
      "personaLines.nobodyAsksNobodyTells",
      "personaLines.aFavourForAFriend",
      "personaLines.iHeardNothing",
      "personaLines.onlyTheRoseKnows",
      "personaLines.noHurryTakeYourTime",
      "personaLines.goodMannersClosedMouths",
      "personaLines.weLookAfterOurOwn",
      "personaLines.thisConversationIsOurs",
    ],
    acts: [
      { id: "tip", ms: 1000, say: "personaLines.respectAndSilence" },
      { id: "glint", ms: 700 },
      SHIFTY,
      { id: "over", ms: 1550, say: "personaLines.shh", glance: [["up", 200], [null, 1250]] },
      { id: "rose", ms: 1350, say: "personaLines.onlyTheRoseKnows", glance: [["down", 100], [null, 1100]] },
      {
        id: "nod",
        ms: 1300,
        say: "personaLines.youHaveMyWord",
        pet: { y: [0, 3, 0], transition: { duration: 1.1, ease: IN_OUT } },
      },
    ],
  },
  masked: {
    id: "masked",
    name: "The Masked Incognito",
    land: false,
    entrance: { id: "enter", ms: 2600, face: [["wink", 300], [null, 700]] },
    arrivals: ["personaLines.whoMe", "personaLines.guessWhoActuallyDont", "personaLines.justPassingThrough"],
    quotes: [
      "personaLines.noFaceNoName",
      "personaLines.theMaskStaysOn",
      "personaLines.thisOldThing",
      "personaLines.youDontKnowMeDoYou",
      "personaLines.aPerfectlyNormalOrb",
      "personaLines.onlyForTheLook",
      "personaLines.youMustMeanSomeoneElse",
      "personaLines.itKeepsSlippingSorry",
      "personaLines.secretIdentitySafe",
      "personaLines.oneWinkMeansYes",
      "personaLines.unmaskedNever",
      "personaLines.yourSecretsNoOnes",
    ],
    acts: [
      { id: "slip", ms: 1450, say: "personaLines.itKeepsSlippingSorry", glance: [["down", 250], [null, 1100]] },
      { id: "wink", ms: 800, say: "personaLines.oneWinkMeansYes", face: [["wink", 0], [null, 450]] },
      { id: "pop", ms: 850, say: "personaLines.onlyForTheLook" },
      SHIFTY,
      { id: "lift", ms: 1400, say: "personaLines.unmaskedNever", glance: [["l", 300], ["r", 650], [null, 1000]] },
      {
        id: "sidestep",
        ms: 1500,
        say: "personaLines.youMustMeanSomeoneElse",
        glance: [["l", 200], [null, 1150]],
        pet: { x: [0, 6, 6, 0], transition: { duration: 1.4, times: [0, 0.25, 0.75, 1], ease: IN_OUT } },
      },
    ],
  },
};

/** Every persona id: the pool a new private chat draws from. */
export const PRIVATE_PERSONA_IDS = Object.keys(PRIVATE_PERSONAS) as PrivatePersonaId[];

/** Persona timings, in ms. */
export const PERSONA_TIMING = {
  /** After the hat starts dropping: the pet squashes as it lands. */
  land: 470,
  /** The lenses / tooth glint as the disguise settles. */
  glint: 520,
  /** The entrance glances and the arrival line start. */
  entrance: 1100,
  /** When the arrival line shows and hides, in ms from the entrance's start. */
  arrivalLine: [200, 2000] as [number, number],
  /** A change from one persona to another: the puff, once the old one has mostly left… */
  beat: 380,
  /** …and the new one's entrance, as the puff clears. */
  arrive: 700,
  /** The first idle act after arriving, then one every… */
  firstIdle: [4200, 5700] as [number, number],
  idleEvery: [6000, 9000] as [number, number],
} as const;
