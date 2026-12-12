// The leak check lives in the Base System (core/leak.ts). The assistant uses it with Minerva's vault pages the whole
// party may read counted as public, so this registers that reader and passes the check through.
import { addPartyText } from '../../core/leak.ts';
import { partyBody } from '../minerva/partyText.ts';

addPartyText(partyBody);
export * from '../../core/leak.ts';
