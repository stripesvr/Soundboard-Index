-- Uploads are now compared with these waveforms, so two that were wrong or missing are set to what
-- browsers read from the same files: I Want Wings and ClairDeLune.
UPDATE sounds SET peaks = '8aceecccbecbdbbcdcccdeeddeccccccabfedeecedcddd10' WHERE id = '2ed1c5fa8f735a0e';
UPDATE sounds SET peaks = '1121137371323355105faea689c794411011113332462000' WHERE id = '6b74f9ae2ce9cdfb' AND peaks IS NULL;
