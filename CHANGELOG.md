# Changelog

Les nouvelles fonctionnalités de LabFactory, par version. Les releases contenant uniquement des correctifs ou des ajustements ne sont pas affichées.

## [3.3.1] — 2026-12-17

- Éditeur de blueprint : téléverser un fichier n’enregistre plus le blueprint, le fichier est joint à la VM au prochain enregistrement
- Labs : un lab qui vient d’être déployé s’affiche « Running », filtre de statut simplifié
- Listes stables pendant le rafraîchissement automatique, textes secondaires plus lisibles

## [3.3.0] — 2026-12-16

- Pool Windows : durée de vie maximale des VMs prêtes, pour remplacer les VMs Windows Server d'évaluation avant qu'elles ne s'éteignent toutes les heures
- Page du pool Windows : réglages regroupés avec une aide sous chaque champ, VMs prêtes par rapport à la cible, alerte pour les templates Windows Server

## [3.2.0] — 2026-12-14

- Ajout d'un cache local pour les images DockerHub

## [3.1.0] — 2026-11-25

- UI improvements

## [3.0.0] — 2026-11-23

- Added a pool of ready VM for Windows

## [2.3.3] — 2026-11-20

- Fix Windows 11 check for OOBE end

## [2.3.2] — 2026-11-19

- Fix deployment: VMID must be unique

## [2.3.1] — 2026-11-17

- Affichage du numéro de module devant le nom du blueprint dans les cartes des salles du dashboard.
- Changement du propriétaire d'un lab déployé réservé aux administrateurs, avec sélection d'un utilisateur existant et blocage pendant une opération en cours.

## [2.3.0] — 2026-11-09

- Add copy value button in details windows

## [2.2.1] — 2026-11-03

- fix running vm detection after a stop/start

## [2.2.0] — 2026-11-02

- Add logs for customization "Ansible"

## [2.1.2] — 2026-10-29

- Add test mode for deployments

## [2.1.1] — 2026-10-28

- IP reset fix

## [2.1.0] — 2026-10-28

- Add snapshot support
- UI change for details page
- Add estimated deployment duration for blueprints

## [2.0.3] — 2026-10-28

- Security fix

## [2.0.0] — 2026-10-10

- UI change

## [1.8.2] — 2026-10-09

- Démarrage et arrêt des labs directement depuis le dashboard.
- Consultation des identifiants des VM dans les détails du déploiement, avec affichage du mot de passe à la demande.
- Aperçu des VM de chaque blueprint dans la bibliothèque.

## [1.8.0] — 2026-09-30

- Tâches Ansible personnalisées par VM (bêta), avec validation et suivi des résultats.
- Modification des personnalisations existantes : nom de machine, fuseau horaire, second disque et configuration de domaine.

## [1.7.10] — 2026-09-29

- Suivi des personnalisations réussies, en attente ou en échec pour chaque VM.
- Reprise des personnalisations incomplètes sans recommencer les étapes réussies.

## [1.7.8] — 2026-09-17

- Génération de mots de passe alphanumériques par poste de travail.
- Export CSV avec les identifiants adaptés au système et à la langue de chaque VM.

## [1.7.7] — 2026-09-17

- Ajout de fichiers à copier sur les VM Windows et Linux lors du déploiement.
- Inventaire des fichiers et de l'espace de stockage pour les administrateurs.
- Choix entre un mot de passe partagé et un mot de passe par poste, avec export CSV des informations des VM.

## [1.7.6] — 2026-09-11

- Suspension des mises à jour Windows pendant 35 jours.
- Actions sur plusieurs VM à la fois : réinitialisation de l'IP, du mot de passe ou suspension des mises à jour, avec suivi par VM.

## [1.7.5] — 2026-07-21

- Filtre pour afficher tous les labs ou uniquement les siens.
- Gestion des droits sur les labs : déploiement et suppression réservés au propriétaire et aux administrateurs.
- Verrouillage des blueprints utilisés par un lab déployé.

## [1.7.3] — 2026-06-25

- Indicateur de disponibilité de Redis.
- Redéploiement d'un poste individuel après l'échec d'un lab.
- Suivi du redémarrage Windows pour chaque VM.

## [1.7.0] — 2026-06-22

- Ajout d'un second disque aux VM Windows et Linux, avec configuration automatique ou disque laissé brut.

## [1.6.0] — 2026-06-19

- Rôles enseignant et administrateur pour contrôler l'accès aux fonctionnalités.
- Affichage du rôle de chaque utilisateur dans la page Users.

## [1.5.0] — 2026-06-16

- Réinitialisation du mot de passe administrateur d'une VM.
- Consultation du changelog et de la version depuis le dashboard.

## [1.4.0] — 2026-06-12

- Publication des versions en développement et en production via CI/CD.

## [1.3.2] — 2026-06-12

- Réinitialisation de l'adresse IP d'une VM Windows ou Linux.

## [1.3.0] — 2026-06-12

- Avertissement lorsqu'une salle est déjà occupée par un lab actif.
- Affichage du propriétaire sur les cartes des labs et des salles.
