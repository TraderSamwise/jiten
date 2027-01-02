/** Does data/jlpt-words.csv fit the named release of JMdict? `yarn build:db` begins with the same check. */
import * as fs from "fs";
import { readWordList } from "./lib/jlpt";
import { checkWordList, getFromRelease } from "./lib/jmdict-release";

getFromRelease("jmdict-eng")
  .then((file) => {
    const { words } = JSON.parse(fs.readFileSync(file, "utf-8"));
    checkWordList(words, readWordList());
    console.log(`Each common word of the ${words.length} has a level.`);
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
