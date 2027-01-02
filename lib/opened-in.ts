import { CommonActions } from "@react-navigation/native";

const TABS = ["dictionary", "lists", "learn", "reader", "settings"];

/**
 * Resets the whole navigation at once to a page on top of its tab, as if it had been tapped there:
 * nothing else flashes up, and the way back leads to the tab. TabRouter goes by the names of the
 * tabs, so one that is added elsewhere cannot move it.
 */
export const openedIn = (tab: "lists" | "reader", page: { name: string; params: object }) =>
  CommonActions.reset({
    index: 0,
    routes: [
      {
        name: "(tabs)",
        state: {
          index: TABS.indexOf(tab),
          routes: TABS.map((name) =>
            name === tab
              ? { name, state: { index: 1, routes: [{ name: "index" }, page] } }
              : { name },
          ),
        },
      },
    ],
  });
