/**
 * The quests. To add one, add an entry:
 *   id           a short name of its own, never changed afterwards (what was found is remembered by it)
 *   level        how hard the clue is: 'easy', 'medium' or 'hard'
 *   clue         what the player is told
 *   lat, lon     where the chest is; where that is water, it floats in a tube
 *   digMetres    a dig this near lights the beacon over the chest
 *   foundMetres  walking this near the lit beacon finds the chest
 *   card         shown once it is found: a title and a few sentences about the place
 */
export const QUEST_LEVELS = ['easy', 'medium', 'hard'];

export const QUESTS = [
  {
    id: 'kilimanjaro',
    level: 'easy',
    clue: 'Climb to the top of the highest mountain in Africa.',
    lat: -3.076,
    lon: 37.353,
    digMetres: 50000,
    foundMetres: 1500,
    card: {
      title: 'Kilimanjaro',
      text: 'At 5,895 m this is the highest mountain in Africa, and the highest on Earth that stands alone and is not part of a range. It is a sleeping volcano with three cones: Kibo, Mawenzi and Shira. It lies only three degrees south of the equator, and still carries ice at its top.',
    },
  },
  {
    id: 'agulhas',
    level: 'easy',
    clue: 'Go to the southern tip of Africa. Not the famous cape: the true one, where two oceans meet.',
    lat: -34.825,
    lon: 20.005,
    digMetres: 50000,
    foundMetres: 1500,
    card: {
      title: 'Cape Agulhas',
      text: 'The Cape of Good Hope is the famous one, but Africa ends here, about 150 km to the south-east. By agreement the line between the Atlantic and Indian oceans runs south from this point. Portuguese sailors named it for the needle of the compass, which around 1500 pointed true north here.',
    },
  },
  {
    id: 'two-niles',
    level: 'medium',
    clue: 'The chest lies where the Blue Nile and the White Nile become one river.',
    lat: 15.612,
    lon: 32.5,
    digMetres: 50000,
    foundMetres: 1500,
    card: {
      title: 'Where the two Niles meet',
      text: 'The White Nile comes from the lakes of East Africa, slow and pale with light clay. The Blue Nile drops out of the Ethiopian highlands, dark with silt, and in flood it brings most of the water. For a few kilometres below the meeting the two colours run side by side. The city of Khartoum stands at this place, which in Arabic is al-Mogran, the confluence.',
    },
  },
  {
    id: 'angara',
    level: 'medium',
    clue: 'Many rivers flow into Lake Baikal and only one flows out. The chest is where it leaves the lake.',
    lat: 51.863,
    lon: 104.858,
    digMetres: 30000,
    foundMetres: 1500,
    card: {
      title: 'The source of the Angara',
      text: 'More than three hundred rivers and streams feed Lake Baikal, the deepest lake on Earth, which holds about a fifth of the unfrozen fresh water on its surface. Only the Angara leaves it. The river is a kilometre wide where it starts, runs 1,800 km to the Yenisey, and so reaches the Arctic Ocean. A rock in the middle of its mouth is called the Shaman Stone.',
    },
  },
  {
    id: 'st-helens',
    level: 'medium',
    clue: 'In 1980 a volcano in the United States blew away its own top. Stand on the rim of what is left.',
    lat: 46.191,
    lon: -122.195,
    digMetres: 20000,
    foundMetres: 1500,
    card: {
      title: 'Mount St. Helens',
      text: 'On 18 May 1980 the north side of this volcano slid away in the largest landslide ever recorded, and the mountain exploded sideways. The summit fell from 2,950 m to 2,549 m, leaving a crater open to the north. Forest was flattened across some 600 square kilometres and 57 people died. A new lava dome and a young glacier have since grown inside the crater.',
    },
  },
  {
    id: 'volga-kama',
    level: 'hard',
    clue: 'The Volga is the longest river in Europe, and the Kama is its greatest tributary. They meet in wide water, like a lake. The chest is on the shore where they join.',
    lat: 55.203,
    lon: 49.268,
    digMetres: 50000,
    foundMetres: 1500,
    card: {
      title: 'Where the Kama joins the Volga',
      text: 'The Volga runs 3,500 km to the Caspian Sea. Where the Kama joins it, south of the city of Kazan, the Kama carries the more water of the two, so by the usual rule the river below should bear its name. The meeting is drowned today under the Kuybyshev Reservoir, the largest in Europe, which is why it looks like a lake and not like two rivers.',
    },
  },
];
