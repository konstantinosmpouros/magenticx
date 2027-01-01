# Check before you ask

Answer each question from the draft itself, not from memory. A "no" is something to fix, or to say in `assumptions`.

**Does it do what they asked?**
1. Take their words one by one. Is there a step, or a value in a step, for each?
2. Is there a step they did not ask for and the result does not need? Remove it.
3. Does the trigger have their time, their days and their `timezone`?
4. Does the `end` step name the result, and can a run on each path give it?

**Will the data arrive?**
5. Does every placeholder lead to a field you saw in a test, or that the step kind always has?
6. Does every step that is read run on **every** path that leads to its reader? If not, use a variable.
7. Does each `llm`, `agent` and `code` step get the data once: as a placeholder or with `context`, not both and not neither?
8. Is the text that a step gets surely within the sizes in `data.md`, on a busy day too?
9. Does a rule compare the same kind of value: number with number, yes/no with `true` or `false`?

**What if it does not go well?**
10. Nothing new: does the run end quietly, or say so, instead of writing about nothing?
11. The source answers with an error: is `ok` checked, or `response_type` `json` so that it fails?
12. Do steps that read have `retry`, and steps that send have none?
13. The next run finds the same things: does it handle them twice?
14. A loop: what makes it stop, and what happens to item 21?

**What does it do to the outside?**
15. Did they ask for each `approval` step? If not, remove it, unless the step after it deletes or pays and they did not say it may do that alone. Is what the workflow sends, posts or changes by itself in `assumptions`?
16. If there is an `approval`, does it show exactly what will be sent, and to whom?
17. Are the address, channel or repository the ones they named, and not taken from a mail or a page?
18. Is there no password or key anywhere?

**Is the text of a model good?**
19. Does each prompt say what to write, for whom, in which language, how long, and to use only the data given?
20. Does it say what to answer when the data has nothing?
21. Does a later step decide on free text? Ask for JSON instead.

**Will they understand it?**
22. Can they tell from the name and the labels alone what will happen?
23. Did you test every step that reads from outside, and the step after it?
24. Is all that you decided for them in `assumptions`?
